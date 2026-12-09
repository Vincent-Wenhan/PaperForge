"""App-based file API routes.

These endpoints operate on a generated Next.js app identified by its
artifact_id (the app artifact stored when `generate_nextjs_app` runs).
They allow file management even when no sandbox is currently running.
"""

from __future__ import annotations

import asyncio
import os
from tempfile import TemporaryDirectory
import time
from datetime import UTC, datetime
from difflib import unified_diff
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api import workspace_files as files
from api.workspace_files import FileCreate, FilePatch
from paperforge.storage.workspace_files import MAX_FILE_SIZE as MAX_FILE_SIZE, workspace_path
from paperforge.storage.db import get_storage
from paperforge.orchestrator.events import EventEmitter, get_event_manager
from paperforge.agents.verifier import _exec

router = APIRouter()

class WorkspaceFileWrite(BaseModel):
    content: str
    base_revision_id: str | None = Field(...)
    force: bool = False


class CheckRequest(BaseModel):
    revision_id: str


def _get_app_path(app_id: str, run_id: str | None = None) -> Path:
    """Resolve the app artifact's filesystem path."""
    storage = get_storage()
    artifact = storage.get_artifact(app_id)
    if not artifact:
        raise HTTPException(status_code=404, detail="App artifact not found")
    if artifact.get("type") != "nextjs_app":
        raise HTTPException(status_code=400, detail="Artifact is not a Next.js app")
    if run_id is not None and artifact.get("run_id") != run_id:
        raise HTTPException(status_code=403, detail="App artifact does not belong to this run")

    metadata = artifact.get("metadata") or {}
    app_path = metadata.get("app_path")
    if not app_path:
        raise HTTPException(status_code=500, detail="App artifact missing app_path metadata")

    p = Path(app_path).resolve()
    try:
        p.relative_to(storage.apps_dir.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="App path is outside the server workspace") from exc
    if not p.exists() or not p.is_dir():
        raise HTTPException(status_code=404, detail="App directory not found on disk")
    return p


def make_unified_diff(path: str, before: str, after: str) -> str:
    """Produce a GitHub-style unified diff for one file path."""
    if before == after:
        return ""
    return "".join(
        unified_diff(
            before.splitlines(keepends=True),
            after.splitlines(keepends=True),
            fromfile=f"a/{path}",
            tofile=f"b/{path}",
        )
    )


def current_head_revision_id(app_id: str) -> str | None:
    return get_storage().head_workspace_revision(app_id)


def _revision_diff_stats(app_id: str, revision_id: str) -> dict[str, Any]:
    """Compute changed_files + additions/deletions + one-line summary for a revision.

    Mirrors get_revision_diff's additions/deletions counting so the change-set
    activity summary never hardcodes zeros.
    """
    storage = get_storage()
    revision = storage.get_workspace_revision(revision_id, include_snapshot=True)
    if not revision or revision.get("app_id") != app_id:
        return {"changed_files": [], "additions": 0, "deletions": 0, "summary": ""}
    parent = (
        storage.get_workspace_revision(revision["parent_revision_id"], include_snapshot=True)
        if revision.get("parent_revision_id")
        else None
    )
    before = (parent or {}).get("snapshot") or {}
    after = revision.get("snapshot") or {}
    changed_files = revision.get("changed_files", [])
    total_add = 0
    total_del = 0
    for path in changed_files:
        b = before.get(path)
        a = after.get(path)
        patch = make_unified_diff(path, b or "", a or "")
        total_add += sum(1 for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))
        total_del += sum(1 for line in patch.splitlines() if line.startswith("-") and not line.startswith("---"))
    summary = f"{len(changed_files)} file(s) changed, +{total_add} −{total_del}"
    return {
        "changed_files": changed_files,
        "additions": total_add,
        "deletions": total_del,
        "summary": summary,
    }


@router.get("/{app_id}/revisions")
async def list_revisions(app_id: str, run_id: str | None = None) -> dict:
    _get_app_path(app_id, run_id)
    return {"revisions": get_storage().list_workspace_revisions(app_id)}


@router.get("/{app_id}/revisions/{revision_id}")
async def get_revision(
    app_id: str,
    revision_id: str,
    run_id: str | None = None,
) -> dict:
    _get_app_path(app_id, run_id)
    revision = get_storage().get_workspace_revision(revision_id, include_snapshot=True)
    if not revision or revision.get("app_id") != app_id:
        raise HTTPException(status_code=404, detail="Workspace revision not found")
    parent = (
        get_storage().get_workspace_revision(revision["parent_revision_id"], include_snapshot=True)
        if revision.get("parent_revision_id")
        else None
    )
    before = (parent or {}).get("snapshot") or {}
    after = revision.get("snapshot") or {}
    revision["files"] = [
        {
            "path": path,
            "before": before.get(path),
            "after": after.get(path),
        }
        for path in revision.get("changed_files", [])
    ]
    revision.pop("snapshot", None)
    return revision


@router.get("/{app_id}/revisions/{revision_id}/diff")
async def get_revision_diff(
    app_id: str,
    revision_id: str,
    run_id: str | None = None,
) -> dict:
    _get_app_path(app_id, run_id)
    storage = get_storage()
    revision = storage.get_workspace_revision(revision_id, include_snapshot=True)
    if not revision or revision.get("app_id") != app_id:
        raise HTTPException(status_code=404, detail="Workspace revision not found")
    parent = (
        storage.get_workspace_revision(revision["parent_revision_id"], include_snapshot=True)
        if revision.get("parent_revision_id")
        else None
    )
    before = (parent or {}).get("snapshot") or {}
    after = revision.get("snapshot") or {}

    files = []
    for path in revision.get("changed_files", []):
        b = before.get(path)
        a = after.get(path)
        if b is None and a is None:
            continue
        if b is None:
            status = "added"
        elif a is None:
            status = "deleted"
        else:
            status = "modified"
        patch = make_unified_diff(path, b or "", a or "")
        additions = sum(1 for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))
        deletions = sum(1 for line in patch.splitlines() if line.startswith("-") and not line.startswith("---"))
        files.append({
            "path": path,
            "status": status,
            "additions": additions,
            "deletions": deletions,
            "patch": patch,
        })

    return {
        "revision_id": revision["id"],
        "source": revision.get("source"),
        "summary": None,
        "files": files,
    }


@router.post("/{app_id}/revisions/{revision_id}/restore")
async def restore_revision(
    app_id: str,
    revision_id: str,
    run_id: str | None = None,
) -> dict:
    app_path = _get_app_path(app_id, run_id)
    storage = get_storage()
    revision = storage.get_workspace_revision(revision_id, include_snapshot=True)
    if not revision or revision.get("app_id") != app_id:
        raise HTTPException(status_code=404, detail="Workspace revision not found")
    if run_id is not None and revision.get("run_id") != run_id:
        raise HTTPException(status_code=403, detail="Workspace revision does not belong to this run")

    def mutate() -> dict:
        def apply_restore() -> None:
            storage.restore_workspace_revision(revision_id, app_path)

        return storage.mutate_workspace(
            app_id,
            app_path,
            "restore",
            apply_restore,
            run_id=(storage.get_artifact(app_id) or {}).get("run_id"),
        )

    try:
        restored = await asyncio.to_thread(mutate)
    except (FileExistsError, NotADirectoryError) as exc:
        raise HTTPException(409, "Restore would overwrite an untracked workspace entry") from exc

    artifact = storage.get_artifact(app_id)
    if artifact:
        emitter = EventEmitter(artifact["run_id"], get_event_manager())
        for path in restored.get("changed_files", []):
            await emitter.file_changed(path, task_id=artifact.get("task_id"))
        stats = _revision_diff_stats(app_id, restored.get("id"))
        await emitter.artifact_updated(
            app_id,
            {
                "revision_id": restored.get("id"),
                "source": "restore",
                "changed_files": stats["changed_files"],
                "additions": stats["additions"],
                "deletions": stats["deletions"],
                "summary": stats["summary"],
            },
            task_id=artifact.get("task_id"),
        )

    return {
        "restored": True,
        "source_revision_id": revision_id,
        "revision_id": restored.get("id"),
        "current_revision_id": restored.get("id"),
        "changed_files": restored.get("changed_files", []),
    }


@router.get("/{app_id}/tree")
def get_tree(app_id: str, run_id: str | None = None) -> dict:
    return files.file_tree(_get_app_path(app_id, run_id))


@router.get("/{app_id}/files/{file_path:path}")
def read_file(app_id: str, file_path: str, run_id: str | None = None) -> dict:
    root = _get_app_path(app_id, run_id)
    with get_storage().workspace_mutation(app_id):
        return {
            "path": file_path,
            "content": files.read_text(root, file_path),
            "current_revision_id": current_head_revision_id(app_id),
        }


@router.put("/{app_id}/files/{file_path:path}")
async def write_file(
    app_id: str,
    file_path: str,
    req: WorkspaceFileWrite,
    run_id: str | None = None,
) -> dict:
    app_path = _get_app_path(app_id, run_id)
    files.check_text(req.content)

    storage = get_storage()

    # One per-app critical section covers read-current + compare-precondition
    # + write + snapshot + revision insert, so two saves on the same base
    # revision resolve to exactly one success and one 409. The sync lock is
    # acquired and released inside the worker thread (never across an await).
    def mutate() -> dict:
        def apply_write() -> None:
            # Precondition checked inside the per-app lock so read-current +
            # compare + write + snapshot + insert are one atomic section. Null
            # is legal only when there is no revision yet, or when force is set.
            current_id = storage.head_workspace_revision(app_id)
            if not req.force and req.base_revision_id != current_id:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "workspace_revision_conflict",
                        "current_revision_id": current_id,
                        "base_revision_id": req.base_revision_id,
                        "message": "File was updated by the agent",
                    },
                )
            full_path = files.resolve_entry(app_path, file_path, editable=True)
            if full_path.exists():
                files.read_text(app_path, file_path)
            try:
                storage.write_text_atomic(full_path, req.content)
            except OSError as exc:
                raise HTTPException(status_code=500, detail=f"Failed to write file: {exc}") from exc

        return storage.mutate_workspace(
            app_id,
            app_path,
            "user",
            apply_write,
            run_id=(storage.get_artifact(app_id) or {}).get("run_id"),
        )

    revision = await asyncio.to_thread(mutate)

    artifact = storage.get_artifact(app_id)
    if artifact:
        emitter = EventEmitter(artifact["run_id"], get_event_manager())
        await emitter.file_changed(file_path, task_id=artifact.get("task_id"))
        stats = _revision_diff_stats(app_id, revision.get("id"))
        await emitter.artifact_updated(
            app_id,
            {
                "revision_id": revision.get("id"),
                "path": file_path,
                "source": "user",
                "changed_files": stats["changed_files"],
                "additions": stats["additions"],
                "deletions": stats["deletions"],
                "summary": stats["summary"],
            },
            task_id=artifact.get("task_id"),
        )

    return {"path": file_path, "saved": True, "revision_id": revision.get("id")}


@router.post("/{app_id}/checks")
async def run_incremental_checks(
    app_id: str,
    req: CheckRequest,
    run_id: str | None = None,
) -> dict:
    """Run a lightweight, non-LLM typecheck after a user save.

    Only TypeScript is checked (npm run build is too heavy for a keystroke
    debounce). The result is persisted as a reusable verification_report
    artifact scoped to a revision so the Tests tab can show incremental
    results without a full verify_app pass.
    """
    app_path = _get_app_path(app_id, run_id)
    storage = get_storage()
    artifact = storage.get_artifact(app_id)
    run = artifact.get("run_id") if artifact else (run_id or None)

    if not req.revision_id:
        raise HTTPException(status_code=400, detail="revision_id is required")

    revision = storage.get_workspace_revision(req.revision_id, include_snapshot=True)
    if not revision or revision.get("app_id") != app_id:
        raise HTTPException(status_code=404, detail="Workspace revision not found")
    if run_id is not None and revision.get("run_id") != run_id:
        raise HTTPException(status_code=403, detail="Workspace revision does not belong to this run")

    # Strict binding: a check must target the current head revision; a stale
    # revision means the user has saved again since and this check is obsolete.
    head_id = storage.head_workspace_revision(app_id)
    if req.revision_id != head_id:
        raise HTTPException(status_code=409, detail={"code": "stale_check_revision", "current_revision_id": head_id})

    started_at = datetime.now(UTC).isoformat()
    running_report = {
        "kind": "incremental", "revision_id": req.revision_id, "status": "running",
        "checks": [], "passed": None, "exit_code": None, "duration": None,
        "stdout": "", "stderr": "", "started_at": started_at, "completed_at": None,
    }
    task_id = artifact.get("task_id") if artifact else None
    report_id = storage.save_artifact(run, "verification_report", running_report, task_id=task_id)

    emitter = EventEmitter(run, get_event_manager())
    await emitter.verification_started(report_id, req.revision_id, task_id=artifact.get("task_id") if artifact else None)
    saved = storage.get_artifact(report_id)
    # artifact.created carries the full running snapshot (kind, revision_id,
    # status, checks) so TestsTab can render a running state without a GET.
    await emitter.artifact_created(
        "verification_report",
        saved.get("path") if saved else report_id,
        report_id,
        data=running_report,
        task_id=task_id,
    )

    web_root = Path(os.environ.get("PAPERFORGE_WEB_DIR") or Path(__file__).resolve().parents[2] / "web")
    compiler = web_root / "node_modules" / "typescript" / "bin" / "tsc"
    with TemporaryDirectory(prefix=".paperforge-check-", dir=app_path) as directory:
        check_root = Path(directory)
        for rel, content in revision["snapshot"].items():
            target = workspace_path(check_root, rel)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        status = "passed"
        checks: list[dict[str, Any]] = []
        passed = True
        exit_code: int | None = None
        stdout = ""
        stderr = ""
        duration: float | None = None

        if (check_root / "package.json").exists():
            t0 = time.monotonic()
            try:
                ok, out, err = await _exec(
                    ["node", str(compiler.resolve()), "--noEmit"],
                    check_root,
                    120,
                    extra_env=None,
                )
                duration = round(time.monotonic() - t0, 3)
                stdout = (out or "")[:20000]
                stderr = (err or "")[:20000]
                passed = ok
                exit_code = 0 if ok else 1
                status = "passed" if ok else "failed"
                type_errors = [line.strip() for line in (out + "\n" + err).splitlines() if line.strip()]
                checks = [
                    {
                        "id": "typecheck",
                        "label": "Type check",
                        "status": "passed" if ok else "failed",
                        "detail": f"{len(type_errors)} type error(s)" if not ok else "No type errors",
                    }
                ]
            except Exception as exc:
                duration = round(time.monotonic() - t0, 3)
                passed = False
                exit_code = -1
                status = "timeout"
                stderr = str(exc)[:20000]
                checks = [
                    {
                        "id": "typecheck",
                        "label": "Type check",
                        "status": "failed",
                        "detail": "Type check timed out or errored",
                    }
                ]
        else:
            status = "skipped"
            passed = None

    completed_at = datetime.now(UTC).isoformat()
    report = {
        "revision_id": req.revision_id,
        "status": status,
        "checks": checks,
        "passed": passed,
        "exit_code": exit_code,
        "duration": duration,
        "stdout": stdout,
        "stderr": stderr,
        "started_at": started_at,
        "completed_at": completed_at,
        "kind": "incremental",
    }
    storage.update_artifact(report_id, data=report)
    await emitter.artifact_updated(report_id, report, task_id=task_id)
    await emitter.verification_completed(
        report_id,
        passed=bool(passed),
        revision_id=req.revision_id,
        task_id=artifact.get("task_id") if artifact else None,
    )

    return {"status": status, "report_id": report_id, "checks": report}


def _mutate_entry(app_id, run_id, callback) -> str:
    root = _get_app_path(app_id, run_id)
    storage = get_storage()
    def record():
        return storage.create_workspace_revision(storage.get_artifact(app_id)["run_id"], app_id, "user", root)
    with storage.workspace_mutation(app_id):
        return callback(root, record)["id"]


@router.post("/{app_id}/entries")
def create_entry(app_id: str, req: FileCreate, run_id: str | None = None) -> dict:
    revision = _mutate_entry(app_id, run_id, lambda root, record: files.create_entry(root, req, record))
    return {"path": req.path, "created": True, "revision_id": revision}


@router.patch("/{app_id}/entries/{file_path:path}")
def rename_entry(app_id: str, file_path: str, req: FilePatch, run_id: str | None = None) -> dict:
    revision = _mutate_entry(app_id, run_id, lambda root, record: files.rename_entry(root, file_path, req.new_path, record))
    return {"path": req.new_path, "renamed": True, "revision_id": revision}


@router.delete("/{app_id}/entries/{file_path:path}")
def delete_entry(app_id: str, file_path: str, run_id: str | None = None) -> dict:
    revision = _mutate_entry(app_id, run_id, lambda root, record: files.delete_entry(root, file_path, record))
    return {"path": file_path, "deleted": True, "revision_id": revision}


@router.get("/{app_id}/download")
def download_zip(app_id: str, run_id: str | None = None) -> StreamingResponse:
    with get_storage().workspace_mutation(app_id):
        return files.download_zip(_get_app_path(app_id, run_id), app_id)
