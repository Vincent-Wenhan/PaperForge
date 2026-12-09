"""File operations for sandbox-backed workspaces."""

import json
from contextlib import contextmanager
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from api import workspace_files as files
from api.workspace_files import FileCreate, FilePatch
from paperforge.storage.db import get_storage
from paperforge.storage.workspace_files import MAX_FILE_SIZE as MAX_FILE_SIZE

router = APIRouter()


class FileWrite(BaseModel):
    content: str


def _root(sandbox_id: str) -> Path:
    sandbox = get_storage().get_sandbox(sandbox_id)
    if not sandbox:
        raise HTTPException(404, "Sandbox not found")
    return Path(sandbox["app_path"]).resolve()


@contextmanager
def _edit(sandbox_id: str):
    storage = get_storage()
    root = _root(sandbox_id)
    sandbox = storage.get_sandbox(sandbox_id)
    apps = storage.list_artifacts(run_id=sandbox["run_id"], artifact_type="nextjs_app")
    app = None
    for artifact in apps:
        metadata = json.loads(artifact["metadata"] or "{}")
        path = metadata.get("app_path")
        if path and Path(path).resolve() == root:
            app = artifact
            break

    def record():
        if app:
            storage.create_workspace_revision(sandbox["run_id"], app["id"], "user", root)

    with storage.workspace_mutation(app["id"] if app else str(root)):
        yield root, record


@router.get("/sandboxes/{sandbox_id}/files/{file_path:path}/download")
def download_single_file(sandbox_id: str, file_path: str) -> FileResponse:
    path = files.existing_file(_root(sandbox_id), file_path)
    return FileResponse(path, media_type="application/octet-stream", filename=path.name)


@router.get("/sandboxes/{sandbox_id}/files/{file_path:path}")
def read_file(sandbox_id: str, file_path: str) -> dict:
    return {"path": file_path, "content": files.read_text(_root(sandbox_id), file_path)}


@router.put("/sandboxes/{sandbox_id}/files/{file_path:path}")
def write_file(sandbox_id: str, file_path: str, req: FileWrite) -> dict:
    files.check_size(len(req.content.encode("utf-8")))
    storage = get_storage()
    with _edit(sandbox_id) as (root, record):
        path = files.resolve_entry(root, file_path, editable=True)
        before = files.read_text(root, file_path) if path.exists() else None
        storage.write_text_atomic(path, req.content)
        try:
            record()
        except BaseException:
            if before is None:
                path.unlink()
            else:
                storage.write_text_atomic(path, before)
            raise
    return {"path": file_path, "saved": True}


@router.post("/sandboxes/{sandbox_id}/entries")
def create_entry(sandbox_id: str, req: FileCreate) -> dict:
    with _edit(sandbox_id) as (root, record):
        files.create_entry(root, req, record)
    return {"path": req.path, "created": True}


@router.patch("/sandboxes/{sandbox_id}/entries/{file_path:path}")
def rename_entry(sandbox_id: str, file_path: str, req: FilePatch) -> dict:
    with _edit(sandbox_id) as (root, record):
        files.rename_entry(root, file_path, req.new_path, record)
    return {"path": req.new_path, "renamed": True}


@router.delete("/sandboxes/{sandbox_id}/entries/{file_path:path}")
def delete_entry(sandbox_id: str, file_path: str) -> dict:
    with _edit(sandbox_id) as (root, record):
        files.delete_entry(root, file_path, record)
    return {"path": file_path, "deleted": True}


@router.get("/sandboxes/{sandbox_id}/tree")
def get_file_tree(sandbox_id: str) -> dict:
    return files.file_tree(_root(sandbox_id))


@router.get("/sandboxes/{sandbox_id}/download")
def download_sandbox_zip(sandbox_id: str) -> StreamingResponse:
    return files.download_zip(_root(sandbox_id), sandbox_id)
