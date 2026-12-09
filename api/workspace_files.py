"""Common file operations for app artifacts and legacy sandboxes."""

from collections.abc import Callable
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import SpooledTemporaryFile, TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from paperforge.storage.workspace_files import (
    ASSET_EXTS, EDITABLE_EXTS, MAX_FILE_SIZE, workspace_entries, workspace_path,
)


class FileCreate(BaseModel):
    type: str
    path: str
    content: str = ""


class FilePatch(BaseModel):
    new_path: str


def resolve_entry(root: Path, path: str, *, editable: bool = False) -> Path:
    try:
        target = workspace_path(root, path)
    except ValueError as exc:
        raise HTTPException(403, str(exc)) from exc
    if editable and target.suffix.lower() not in EDITABLE_EXTS:
        raise HTTPException(403, "Unsupported file type")
    return target


def check_size(size: int) -> None:
    if size > MAX_FILE_SIZE:
        raise HTTPException(413, "File too large")


def check_text(content: str) -> None:
    if "\0" in content:
        raise HTTPException(415, "Binary content cannot be edited as text")
    check_size(len(content.encode("utf-8")))


def existing_file(root: Path, path: str) -> Path:
    target = resolve_entry(root, path, editable=True)
    if not target.is_file():
        raise HTTPException(404, "File not found")
    check_size(target.stat().st_size)
    return target


def read_text(root: Path, path: str) -> str:
    try:
        content = existing_file(root, path).read_text(encoding="utf-8")
        check_text(content)
        return content
    except UnicodeDecodeError as exc:
        raise HTTPException(415, "File is not UTF-8 text") from exc


@contextmanager
def _entry_edit(target: Path):
    """Undo the exact filesystem operation, including newly created parents."""
    missing = []
    parent = target.parent
    while not parent.exists():
        missing.append(parent)
        parent = parent.parent
    with ExitStack() as rollback:
        for parent in reversed(missing):
            parent.mkdir()
            rollback.callback(parent.rmdir)
        yield rollback
        rollback.pop_all()


def create_entry(root: Path, req: FileCreate, record: Callable = lambda: None):
    if req.type not in {"file", "directory"}:
        raise HTTPException(400, "Entry type must be file or directory")
    target = resolve_entry(root, req.path, editable=req.type == "file")
    check_text(req.content)
    try:
        with _entry_edit(target) as rollback:
            if req.type == "directory":
                target.mkdir()
                rollback.callback(target.rmdir)
            else:
                with target.open("x", encoding="utf-8") as file:
                    rollback.callback(target.unlink)
                    file.write(req.content)
            return record()
    except (FileExistsError, NotADirectoryError) as exc:
        raise HTTPException(409, "Entry already exists or parent is a file") from exc


def rename_entry(root: Path, path: str, new_path: str, record: Callable = lambda: None):
    source = resolve_entry(root, path)
    if not source.exists():
        raise HTTPException(404, "Source not found")
    target = resolve_entry(root, new_path, editable=source.is_file())
    if target.exists() or source in target.parents:
        raise HTTPException(409, "Invalid move or target already exists")
    with _entry_edit(target) as rollback:
        source.rename(target)
        rollback.callback(target.rename, source)
        return record()


def delete_entry(root: Path, path: str, record: Callable = lambda: None):
    target = resolve_entry(root, path)
    if not target.exists():
        raise HTTPException(404, "Entry not found")
    # Keep even binary assets and empty directories until the revision commits.
    with TemporaryDirectory(dir=root, prefix=".paperforge-check-delete-") as stage:
        backup = Path(stage) / "entry"
        target.rename(backup)
        try:
            return record()
        except BaseException:
            backup.rename(target)
            raise


def file_tree(root: Path) -> dict:
    tree = []
    if root.is_dir():
        for path in workspace_entries(root):
            directory = path.is_dir()
            if directory or path.suffix.lower() in EDITABLE_EXTS:
                tree.append({
                    "path": path.relative_to(root).as_posix(),
                    "type": "directory" if directory else "file",
                    "size": 0 if directory else path.stat().st_size,
                })
    return {"tree": tree}


def download_zip(root: Path, name: str) -> StreamingResponse:
    if not root.is_dir():
        raise HTTPException(404, "App directory not found")
    archive = SpooledTemporaryFile(max_size=2 * 1024 * 1024)
    try:
        with ZipFile(archive, "w", ZIP_DEFLATED) as zipped:
            for path in workspace_entries(root):
                if path.is_dir() or path.suffix.lower() in EDITABLE_EXTS | ASSET_EXTS:
                    zipped.write(path, path.relative_to(root).as_posix())
        archive.seek(0)
        return StreamingResponse(
            iter(lambda: archive.read(64 * 1024), b""),
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{name}.zip"'},
            background=BackgroundTask(archive.close),
        )
    except BaseException:
        archive.close()
        raise
