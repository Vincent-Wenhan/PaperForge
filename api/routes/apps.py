"""App-based file API routes.

These endpoints operate on a generated Next.js app identified by its
artifact_id (the app artifact stored when `generate_nextjs_app` runs).
They allow file management even when no sandbox is currently running.
"""

from __future__ import annotations

import io
import shutil
import time
import uuid
import zipfile
from datetime import datetime
from difflib import unified_diff
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from paperforge.storage.db import get_storage
from paperforge.orchestrator.events import EventEmitter, get_event_manager
from paperforge.agents.verifier import _exec

router = APIRouter()

ALLOWED_EXTS = {
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".json", ".css", ".md", ".txt",
    ".html", ".svg",
}
BLOCKED_PARTS = {"node_modules", ".next", ".git", "dist", "build", ".cache"}
MAX_FILE_SIZE = 1_000_000


class FileWrite(BaseModel):
    content: str
    base_revision_id: str | None = Field(...)
    force: bool = False


class CheckRequest(BaseModel):
    revision_id: str


class FileCreate(BaseModel):
    type: str  # "file" or "directory"
    path: str
    content: str = ""


class FilePatch(BaseModel):
    new_path: str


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


def _resolve_safe(app_path: Path, file_path: str) -> Path:
    if not file_path:
        raise HTTPException(status_code=400, detail="Empty file path")

    base = app_path.resolve()
    full_path = (base / file_path).resolve()

    try:
        full_path.relative_to(base)
    except (ValueError, RuntimeError):
        raise HTTPException(status_code=403, detail="Path outside app") from None

    if any(part in BLOCKED_PARTS for part in full_path.parts):
        raise HTTPException(status_code=403, detail="Blocked path segment")

    return full_path


def _resolve_safe_file(app_path: Path, file_path: str) -> Path:
    full_path = _resolve_safe(app_path, file_path)
    if full_path.suffix.lower() not in ALLOWED_EXTS:
        raise HTTPException(
            status_code=403,
            detail=f"Unsupported file type: {full_path.suffix or '(none)'}",
        )
    return full_path


def _ensure_content_size(content: str) -> None:
    if len(content.encode("utf-8")) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File too large")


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


def _record_revision(
    app_id: str,
    app_path: Path,
    source: str = "user",
) -> dict:
    storage = get_storage()
    artifact = storage.get_artifact(app_id)
    if not artifact:
        return {}
    return storage.create_workspace_revision(
        run_id=artifact["run_id"],
        app_id=app_id,
        source=source,
        app_path=app_path,
    )


def current_head_revision_id(app_id: str) -> str | None:
    return get_storage().head_workspace_revision(app_id)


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

    import asyncio

    def mutate() -> dict:
        with storage.workspace_mutation(app_id):
            try:
                storage.restore_workspace_revision(revision_id, app_path)
            except (OSError, ValueError) as exc:
                raise HTTPException(status_code=409, detail=f"Could not restore workspace revision: {exc}") from exc

            try:
                restored = storage.create_workspace_revision(
                    run_id=(storage.get_artifact(app_id) or {}).get("run_id"),
                    app_id=app_id,
                    source="restore",
                    app_path=app_path,
                )
            except Exception:
                # Revision insert failed after the workspace was rewritten: roll
                # the files back to the restored revision's snapshot so the
                # workspace and head revision never diverge.
                storage.restore_workspace_revision(revision_id, app_path)
                raise
            return restored

    restored = await asyncio.to_thread(mutate)

    artifact = storage.get_artifact(app_id)
    if artifact:
        emitter = EventEmitter(artifact["run_id"], get_event_manager())
        for path in restored.get("changed_files", []):
            await emitter.file_changed(path, task_id=artifact.get("task_id"))
        await emitter.artifact_updated(
            app_id,
            {"revision_id": restored.get("id"), "source": "restore"},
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
async def get_tree(app_id: str, run_id: str | None = None) -> dict:
    app_path = _get_app_path(app_id, run_id)
    tree: list[dict] = []

    for path in sorted(app_path.rglob("*")):
        if not path.exists():
            continue
        rel_parts = path.relative_to(app_path).parts
        if any(part in BLOCKED_PARTS for part in rel_parts):
            continue
        if path.is_file() and path.suffix.lower() not in ALLOWED_EXTS:
            continue
        rel_path = "/".join(rel_parts)
        tree.append({
            "path": rel_path,
            "type": "directory" if path.is_dir() else "file",
            "size": path.stat().st_size if path.is_file() else 0,
        })

    return {"tree": tree}


@router.get("/{app_id}/files/{file_path:path}")
async def read_file(app_id: str, file_path: str, run_id: str | None = None) -> dict:
    app_path = _get_app_path(app_id, run_id)
    full_path = _resolve_safe_file(app_path, file_path)

    if not full_path.exists() or not full_path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    if full_path.stat().st_size > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File too large")

    return {
        "path": file_path,
        "content": full_path.read_text(encoding="utf-8"),
        "current_revision_id": current_head_revision_id(app_id),
    }


@router.put("/{app_id}/files/{file_path:path}")
async def write_file(
    app_id: str,
    file_path: str,
    req: FileWrite,
    run_id: str | None = None,
) -> dict:
    app_path = _get_app_path(app_id, run_id)
    full_path = _resolve_safe_file(app_path, file_path)
    _ensure_content_size(req.content)

    storage = get_storage()

    # One per-app critical section covers read-current + compare-precondition
    # + write + snapshot + revision insert, so two saves on the same base
    # revision resolve to exactly one success and one 409. The sync lock is
    # acquired and released inside the worker thread (never across an await).
    import asyncio

    def mutate() -> dict:
        with storage.workspace_mutation(app_id):
            current_id = storage.head_workspace_revision(app_id)
            # Precondition: null is legal only when there is no revision yet, or
            # when force is set. A stale explicit id always conflicts.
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

            previous_content = full_path.read_text(encoding="utf-8") if full_path.exists() else None
            try:
                storage.write_text_atomic(full_path, req.content)
            except OSError as exc:
                raise HTTPException(status_code=500, detail=f"Failed to write file: {exc}") from exc

            try:
                revision = storage.create_workspace_revision(
                    run_id=(storage.get_artifact(app_id) or {}).get("run_id"),
                    app_id=app_id,
                    source="user",
                    app_path=app_path,
                )
            except Exception:
                # Snapshot/revision insert failed: roll the file back so the
                # workspace and the revision head never diverge.
                if previous_content is None:
                    full_path.unlink(missing_ok=True)
                else:
                    storage.write_text_atomic(full_path, previous_content)
                raise

            return revision

    revision = await asyncio.to_thread(mutate)

    artifact = storage.get_artifact(app_id)
    if artifact:
        emitter = EventEmitter(artifact["run_id"], get_event_manager())
        await emitter.file_changed(file_path, task_id=artifact.get("task_id"))
        await emitter.artifact_updated(
            app_id,
            {"revision_id": revision.get("id"), "path": file_path, "source": "user"},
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
    import time

    app_path = _get_app_path(app_id, run_id)
    storage = get_storage()
    artifact = storage.get_artifact(app_id)
    run = artifact.get("run_id") if artifact else (run_id or None)

    if not req.revision_id:
        raise HTTPException(status_code=400, detail="revision_id is required")

    revision = storage.get_workspace_revision(req.revision_id)
    if not revision or revision.get("app_id") != app_id:
        raise HTTPException(status_code=404, detail="Workspace revision not found")
    if run_id is not None and revision.get("run_id") != run_id:
        raise HTTPException(status_code=403, detail="Workspace revision does not belong to this run")

    # Strict binding: a check must target the current head revision; a stale
    # revision means the user has saved again since and this check is obsolete.
    head_id = storage.head_workspace_revision(app_id)
    if req.revision_id != head_id:
        raise HTTPException(status_code=409, detail={"code": "stale_check_revision", "current_revision_id": head_id})

    started_at = datetime.utcnow().isoformat()
    report_id = storage.save_artifact(
        run,
        "verification_report",
        {
            "revision_id": req.revision_id,
            "status": "running",
            "checks": [],
            "passed": None,
            "exit_code": None,
            "duration": None,
            "stdout": "",
            "stderr": "",
            "started_at": started_at,
            "completed_at": None,
            "kind": "incremental",
        },
        task_id=artifact.get("task_id") if artifact else None,
    )

    emitter = EventEmitter(run, get_event_manager())
    await emitter.verification_started(report_id, req.revision_id, task_id=artifact.get("task_id") if artifact else None)
    saved = storage.get_artifact(report_id)
    await emitter.artifact_created(
        "verification_report",
        saved.get("path") if saved else report_id,
        report_id,
        task_id=artifact.get("task_id") if artifact else None,
    )

    status = "passed"
    checks: list[dict[str, Any]] = []
    passed = True
    exit_code: int | None = None
    stdout = ""
    stderr = ""
    duration: float | None = None

    if (app_path / "package.json").exists():
        t0 = time.monotonic()
        try:
            ok, out, err = await _exec(
                ["npx", "--no-install", "tsc", "--noEmit"],
                app_path,
                120,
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

    completed_at = datetime.utcnow().isoformat()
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
    try:
        storage.update_artifact(report_id, data=report)
    except Exception:
        raise

    await emitter.artifact_updated(
        report_id,
        {"revision_id": req.revision_id, "status": status, "passed": passed},
        task_id=artifact.get("task_id") if artifact else None,
    )
    await emitter.verification_completed(
        report_id,
        passed=bool(passed),
        revision_id=req.revision_id,
        task_id=artifact.get("task_id") if artifact else None,
    )

    return {"status": status, "report_id": report_id, "checks": report}


@router.post("/{app_id}/entries")
async def create_entry(
    app_id: str,
    req: FileCreate,
    run_id: str | None = None,
) -> dict:
    app_path = _get_app_path(app_id, run_id)
    if req.type not in {"file", "directory"}:
        raise HTTPException(status_code=400, detail="Entry type must be file or directory")
    full_path = _resolve_safe(app_path, req.path)

    storage = get_storage()
    import asyncio

    def mutate() -> dict:
        with storage.workspace_mutation(app_id):
            if full_path.exists():
                raise HTTPException(status_code=409, detail="Entry already exists")

            if req.type == "directory":
                full_path.mkdir(parents=True, exist_ok=False)
            else:
                if full_path.suffix.lower() not in ALLOWED_EXTS:
                    raise HTTPException(status_code=403, detail=f"Unsupported file type: {full_path.suffix or '(none)'}")
                _ensure_content_size(req.content)
                full_path.parent.mkdir(parents=True, exist_ok=True)
                try:
                    storage.write_text_atomic(full_path, req.content)
                except OSError as exc:
                    raise HTTPException(status_code=500, detail=f"Failed to write file: {exc}") from exc

            try:
                revision = _record_revision(app_id, app_path)
            except Exception:
                full_path.unlink(missing_ok=True)
                raise
            return revision

    revision = await asyncio.to_thread(mutate)
    return {"path": req.path, "created": True, "revision_id": revision.get("id")}


@router.patch("/{app_id}/entries/{file_path:path}")
async def rename_entry(
    app_id: str,
    file_path: str,
    req: FilePatch,
    run_id: str | None = None,
) -> dict:
    app_path = _get_app_path(app_id, run_id)
    src = _resolve_safe(app_path, file_path)
    if not src.exists():
        raise HTTPException(status_code=404, detail="Source not found")

    new_path = _resolve_safe(app_path, req.new_path)
    if src.is_file() and new_path.suffix.lower() not in ALLOWED_EXTS:
        raise HTTPException(status_code=403, detail=f"Unsupported file type: {new_path.suffix or '(none)'}")

    storage = get_storage()
    import asyncio

    def mutate() -> dict:
        with storage.workspace_mutation(app_id):
            if new_path.exists():
                raise HTTPException(status_code=409, detail="Target already exists")

            new_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(new_path))
            try:
                revision = _record_revision(app_id, app_path)
            except Exception:
                shutil.move(str(new_path), str(src))
                raise
            return revision

    revision = await asyncio.to_thread(mutate)
    return {"path": str(new_path), "renamed": True, "revision_id": revision.get("id")}


@router.delete("/{app_id}/entries/{file_path:path}")
async def delete_entry(app_id: str, file_path: str, run_id: str | None = None) -> dict:
    app_path = _get_app_path(app_id, run_id)
    full_path = _resolve_safe(app_path, file_path)
    if not full_path.exists():
        raise HTTPException(status_code=404, detail="Not found")

    storage = get_storage()
    import asyncio

    def mutate() -> dict:
        with storage.workspace_mutation(app_id):
            was_dir = full_path.is_dir()
            # Move to a sibling temp name first so a failed revision insert can
            # restore it.
            trash = full_path.with_name(full_path.name + f".tmp-{uuid.uuid4().hex[:8]}")
            shutil.move(str(full_path), str(trash))
            try:
                revision = _record_revision(app_id, app_path)
            except Exception:
                shutil.move(str(trash), str(full_path))
                raise
            shutil.rmtree(trash) if was_dir else trash.unlink(missing_ok=True)
            return revision

    revision = await asyncio.to_thread(mutate)
    return {"path": file_path, "deleted": True, "revision_id": revision.get("id")}


@router.get("/{app_id}/download")
async def download_zip(app_id: str, run_id: str | None = None) -> StreamingResponse:
    app_path = _get_app_path(app_id, run_id)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in app_path.rglob("*"):
            if not path.exists() or not path.is_file():
                continue
            rel_parts = path.relative_to(app_path).parts
            if any(part in BLOCKED_PARTS for part in rel_parts):
                continue
            if path.suffix.lower() not in ALLOWED_EXTS:
                continue
            arcname = "/".join(rel_parts)
            zf.write(path, arcname)

    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={app_id}.zip"},
    )
