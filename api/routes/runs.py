"""Runs API routes."""

from __future__ import annotations

import base64
import json
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from paperforge.orchestrator.events import EventEmitter, get_event_manager
from paperforge.orchestrator.tasks import get_run_task_manager
from paperforge.storage.db import get_storage

router = APIRouter()

# Activity projection types. preview.ready has a real production emitter
# (paperforge.orchestrator.events.preview_ready); file.* and
# verification.completed are projected for future workflow wiring (Phase B
# backend gap) and are fed today by E2E/mocked state.
ACTIVITY_EVENT_TYPES = [
    "file.created",
    "file.changed",
    "preview.ready",
    "verification.completed",
    "artifact.updated",
]

# Allowlisted product-status filters for GET /api/runs. Anything outside this
# set is a 400; an unrecognized status must never fall through to a raw match.
PRODUCT_STATUS_FILTERS = {"working", "waiting_for_you", "failed", "preview_ready"}


class RunCreate(BaseModel):
    title: str | None = None


class RunUpdate(BaseModel):
    title: str | None = None
    pinned: bool | None = None


class Run(BaseModel):
    id: str
    title: str
    status: str
    phase: str = "init"
    pinned: bool = False
    archived_at: str | None = None
    last_message_at: str | None = None
    created_at: str
    updated_at: str
    product_status: str | None = None


class RunListResponse(BaseModel):
    items: list[Run]
    next_cursor: str | None = None
    has_more: bool = False


def _to_run(row: dict) -> Run:
    return Run(
        id=row["id"],
        title=row["title"],
        status=row["status"],
        phase=row.get("phase") or "init",
        pinned=bool(row.get("pinned", 0)),
        archived_at=row.get("archived_at"),
        last_message_at=row.get("last_message_at"),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        product_status=row.get("product_status"),
    )


def _to_message(row: dict[str, Any]) -> dict[str, Any]:
    """Return one stable message shape for initial hydration and SSE merges."""
    message = dict(row)
    public_id = message.get("public_id") or f"msg_{message.get('id')}"
    message["public_id"] = public_id
    message["id"] = public_id
    message["content"] = message.get("content") or ""
    message["status"] = message.get("status") or "completed"
    if message.get("parts") is None:
        message["parts"] = []
    return message


def _to_artifact(storage: Any, row: dict[str, Any]) -> dict[str, Any]:
    artifact = storage.get_artifact(row["id"]) or dict(row)
    artifact.setdefault("metadata", {})
    artifact.setdefault("data", {})
    return artifact


def _to_approval(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "approval_id": row["id"],
        "run_id": row["run_id"],
        "task_id": row.get("task_id"),
        "tool": row["tool_name"],
        "tool_name": row["tool_name"],
        "args": row.get("args") or {},
        "status": row["status"],
        "created_at": row["created_at"],
        "resolved_at": row.get("resolved_at"),
    }


def _to_preview(sandbox: dict[str, Any] | None) -> dict[str, Any]:
    if sandbox is None:
        return {"status": "idle", "sandbox_id": None}
    status = sandbox.get("status")
    preview_status = sandbox.get("preview_status")
    if preview_status == "idle" and status in {"pending", "starting", "running"}:
        preview_status = "starting"
    elif preview_status == "idle" and status == "stopped":
        preview_status = "stopped"
    elif preview_status == "idle" and status in {"error", "failed"}:
        preview_status = "degraded"
    elif preview_status not in {"idle", "starting", "running", "degraded", "stopped", "error"}:
        preview_status = (
            "starting"
            if status in {"pending", "starting", "running"}
            else "degraded"
            if status in {"error", "failed"}
            else "stopped"
        )
    return {
        "status": preview_status,
        "sandbox_id": sandbox.get("id"),
        "preview_url": (
            sandbox.get("preview_url") or f"/api/preview/{sandbox['id']}/"
            if preview_status == "running"
            else None
        ),
        "error": sandbox.get("error"),
    }


def _to_task(row: dict[str, Any]) -> dict[str, Any]:
    task = dict(row)
    task.setdefault("task_id", task.get("id"))
    return task


def _to_event(row: dict[str, Any]) -> dict[str, Any]:
    """Normalize a durable run_event row into the SSE v2 envelope shape."""
    data = row.get("data") or {}
    if isinstance(data, str):
        try:
            import json

            data = json.loads(data)
        except (json.JSONDecodeError, TypeError):
            data = {}
    return {
        "id": row["id"],
        "seq": row["seq"],
        "run_id": row["run_id"],
        "task_id": row.get("task_id"),
        "type": row["type"],
        "ts": row.get("created_at"),
        "data": data,
    }


def _encode_cursor(row: dict) -> str:
    payload = json.dumps(
        [
            bool(row.get("pinned", 0)),
            row.get("last_message_at") or row.get("created_at"),
            row.get("created_at"),
            row.get("id"),
        ]
    )
    return base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def _decode_cursor(raw: str) -> tuple:
    try:
        padded = raw + "=" * (-len(raw) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    except (ValueError, TypeError, json.JSONDecodeError):
        raise HTTPException(status_code=400, detail="Invalid cursor")
    if not isinstance(data, list) or len(data) != 4:
        raise HTTPException(status_code=400, detail="Invalid cursor")
    return tuple(data)


@router.post("", response_model=Run)
async def create_run(req: RunCreate) -> Run:
    storage = get_storage()
    run_id = f"run_{uuid.uuid4().hex}"
    # Default title is "New Run" so the auto-title logic in messages.py
    # can detect first-message and rename. User-supplied titles win.
    title = req.title or "New Run"
    run = storage.create_run(run_id=run_id, title=title, status="active")
    return _to_run(run)


@router.get("", response_model=RunListResponse)
async def list_runs(
    q: str | None = None,
    status: str | None = None,
    paper_id: str | None = None,
    archived: bool = False,
    cursor: str | None = None,
    limit: int = Query(50, ge=1, le=200),
) -> RunListResponse:
    storage = get_storage()
    if status is not None and status not in PRODUCT_STATUS_FILTERS:
        raise HTTPException(status_code=400, detail="Invalid status filter")
    cur = _decode_cursor(cursor) if cursor else None
    rows = storage.list_runs_paginated(
        limit=limit,
        cursor=cur,
        query=q,
        status=status,
        paper_id=paper_id,
        archived=archived,
    )
    items = [_to_run(r) for r in rows]
    has_more = len(items) == limit and len(items) > 0
    # Fetch one extra row so has_more is exact rather than assumed when the
    # page is exactly full. Re-querying keeps the projection authoritative.
    if has_more:
        probe = storage.list_runs_paginated(
            limit=1,
            cursor=(
                bool(items[-1].pinned),
                items[-1].last_message_at or items[-1].created_at,
                items[-1].created_at,
                items[-1].id,
            ),
            query=q,
            status=status,
            paper_id=paper_id,
            archived=archived,
        )
        has_more = len(probe) > 0
    next_cursor = _encode_cursor(dict(
        id=items[-1].id,
        pinned=items[-1].pinned,
        last_message_at=items[-1].last_message_at,
        created_at=items[-1].created_at,
    )) if has_more else None
    return RunListResponse(items=items, next_cursor=next_cursor, has_more=has_more)


@router.get("/{run_id}", response_model=Run)
async def get_run(run_id: str) -> Run:
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    return _to_run(run)


@router.patch("/{run_id}", response_model=Run)
async def update_run(run_id: str, req: RunUpdate) -> Run:
    storage = get_storage()
    run = storage.update_run(
        run_id=run_id,
        title=req.title,
        pinned=req.pinned,
    )
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    await EventEmitter(run_id, get_event_manager()).run_updated(
        title=run.get("title"),
        pinned=bool(run.get("pinned", 0)),
    )
    return _to_run(run)


@router.post("/{run_id}/archive", response_model=Run)
async def archive_run(run_id: str) -> Run:
    storage = get_storage()
    run = storage.archive_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    await EventEmitter(run_id, get_event_manager()).run_updated(
        archived_at=run.get("archived_at"),
    )
    return _to_run(run)


@router.post("/{run_id}/restore", response_model=Run)
async def restore_run(run_id: str) -> Run:
    storage = get_storage()
    run = storage.restore_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    await EventEmitter(run_id, get_event_manager()).run_updated(
        archived_at=run.get("archived_at"),
    )
    return _to_run(run)


@router.delete("/{run_id}")
async def delete_run(run_id: str) -> dict:
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")

    task_manager = get_run_task_manager()
    await task_manager.cancel_and_wait(run_id)
    storage.delete_run(run_id)
    return {"status": "deleted", "run_id": run_id}


@router.post("/{run_id}/cancel")
async def cancel_run(run_id: str) -> dict:
    """Cancel the run's current active task.

    Task-level stop: the Run stays an active persistent thread and remains
    available for follow-up messages. Kept for backward compatibility; the
    new task-level endpoint lives on the tasks router.
    """
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    if run.get("archived_at"):
        raise HTTPException(status_code=409, detail="Run is archived")

    task_manager = get_run_task_manager()
    await task_manager.cancel_and_wait(run_id)

    previous_status = run["status"]
    storage.update_run_status(run_id, "active")
    event_manager = get_event_manager()
    emitter = EventEmitter(run_id=run_id, manager=event_manager)
    await emitter.run_status_changed("active", previous_status)
    return {"status": "cancelled", "run_id": run_id}


@router.post("/{run_id}/papers/{paper_id}")
async def attach_paper(run_id: str, paper_id: str) -> dict:
    """Attach a library paper to a run."""
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    paper = storage.get_paper(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    storage.attach_paper_to_run(run_id, paper_id)
    return {"status": "attached", "run_id": run_id, "paper_id": paper_id}


@router.delete("/{run_id}/papers/{paper_id}")
async def detach_paper(run_id: str, paper_id: str) -> dict:
    """Detach a paper from a run."""
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    removed = storage.detach_paper_from_run(run_id, paper_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Paper not attached to this run")
    return {"status": "detached", "run_id": run_id, "paper_id": paper_id}


@router.get("/{run_id}/papers")
async def list_run_papers(run_id: str) -> dict:
    """List papers attached to a run."""
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    papers = storage.list_run_papers(run_id)
    return {"papers": papers}


@router.get("/{run_id}/state")
async def get_run_state(run_id: str) -> dict:
    """Aggregate run state in one request.

    Returns run, messages, artifacts, sandbox, pending_approvals,
    and event_cursor so the frontend can hydrate in a single shot
    and then connect SSE with after_seq=event_cursor.
    """
    storage = get_storage()
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")

    messages = [_to_message(row) for row in storage.list_messages(run_id)]
    artifacts = [
        _to_artifact(storage, row)
        for row in storage.list_artifacts(run_id=run_id)
    ]
    sandbox = storage.get_latest_sandbox_for_run(run_id)
    approvals = [
        _to_approval(row)
        for row in storage.list_approvals(run_id=run_id, status="pending")
    ]
    all_approvals = [
        _to_approval(row)
        for row in storage.list_approvals(run_id=run_id)
    ]
    tasks = [_to_task(row) for row in storage.list_tasks(run_id)]
    steps = storage.list_steps(run_id)
    event_cursor = storage.get_max_event_seq(run_id)
    # Durable events feed Activity recovery. Only Activity-relevant types are
    # projected (file.*, preview.ready, verification.completed); high-frequency
    # deltas (message.delta, build/sandbox log deltas) are never rendered as
    # Activity — their durable summary lives in the steps table. Filtering runs
    # in SQL and pages the filtered result in full, so relevant events beyond
    # the first `limit` rows of the raw stream are not dropped.
    activity_events = [
        _to_event(row)
        for row in storage.list_run_activity_events(
            run_id,
            event_types=ACTIVITY_EVENT_TYPES,
            up_to_seq=event_cursor,
        )
    ]

    return {
        "run": _to_run(run).model_dump(),
        "messages": messages,
        "artifacts": artifacts,
        "sandbox": sandbox,
        "preview": _to_preview(sandbox),
        "pending_approvals": approvals,
        "approvals": all_approvals,
        "tasks": tasks,
        "steps": steps,
        "event_cursor": event_cursor,
        "events": activity_events,
    }


@router.get("/{run_id}/artifacts")
async def list_artifacts(run_id: str, artifact_type: str | None = None) -> list[dict]:
    storage = get_storage()
    return storage.list_artifacts(run_id=run_id, artifact_type=artifact_type)
