"""Filesystem rules shared by workspace browsing, export and revision storage."""

import ntpath
import os
import stat
from collections.abc import Iterator
from pathlib import Path, PureWindowsPath

MAX_FILE_SIZE = 1_000_000
BLOCKED_PARTS = {".git", ".next", ".cache", ".paperforge-check", "node_modules", "dist", "build"}
EDITABLE_EXTS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".md", ".txt", ".html", ".svg"}
ASSET_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".ico", ".woff", ".woff2", ".ttf"}


def windows_reserved(name: str) -> bool:
    if hasattr(ntpath, "isreserved"):
        return ntpath.isreserved(name)
    return PureWindowsPath(name).is_reserved()


def blocked(name: str) -> bool:
    lower = name.casefold()
    return lower in BLOCKED_PARTS or lower.startswith(".paperforge-check-")


def linked(path: Path) -> bool:
    # Windows junctions are reparse points but do not always report is_symlink().
    return path.is_symlink() or bool(
        os.name == "nt" and path.exists()
        and getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def workspace_path(root: Path, relative: str) -> Path:
    parts = relative.replace("\\", "/").split("/")
    if PureWindowsPath(relative).drive or any(
        not part or part in {".", ".."} or blocked(part) or ":" in part or "\0" in part
        or (os.name == "nt" and (part.endswith((" ", ".")) or windows_reserved(part)))
        for part in parts
    ):
        raise ValueError("Invalid workspace path")
    target = root
    for part in parts:
        target = target / part
        if linked(target):
            raise ValueError("Linked paths are outside the editable workspace")
    if not target.resolve().is_relative_to(root.resolve()):
        raise ValueError("Path outside workspace")
    return target


def _raise_walk_error(error: OSError) -> None:
    raise error


def workspace_entries(root: Path) -> Iterator[Path]:
    """Walk actual workspace entries without descending into dependencies or links."""
    for directory, directories, files in os.walk(root, onerror=_raise_walk_error):
        parent = Path(directory)
        directories[:] = sorted(d for d in directories if not blocked(d) and not linked(parent / d))
        for name in directories:
            yield parent / name
        for name in sorted(files):
            path = parent / name
            if not blocked(name) and not linked(path) and path.is_file():
                yield path
