"""Library API routes: upload/list/delete/rename papers."""

from __future__ import annotations

import json
import re
from itertools import count
from pathlib import Path, PureWindowsPath

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from paperforge.storage.db import get_storage
from paperforge.storage.workspace_files import windows_reserved

router = APIRouter()
MAX_PDF_SIZE = 25 * 1024 * 1024


class PaperUpdate(BaseModel):
    title: str | None = None


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", name).strip("_").lower()
    return slug or "paper"


@router.get("")
async def list_papers() -> dict:
    storage = get_storage()
    papers = storage.list_papers()
    return {"papers": papers}


@router.post("/upload")
def upload_paper(file: UploadFile) -> dict:
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(400, "Only PDF files are supported")
    header = file.file.read(5)
    if not header:
        raise HTTPException(400, "PDF file is empty")
    if header != b"%PDF-":
        raise HTTPException(400, "Uploaded file is not a valid PDF")
    file.file.seek(0)
    storage = get_storage()
    title = PureWindowsPath(file.filename).stem
    slug = _slugify(title)[:100]
    if windows_reserved(slug):
        slug = "paper_" + slug

    for index in count(1):
        paper_id = slug if index == 1 else f"{slug}_{index}"
        if storage.get_paper(paper_id):
            continue
        pdf_path = storage.library_dir / f"{paper_id}.pdf"
        try:
            output = pdf_path.open("xb")
        except FileExistsError:
            continue
        break

    try:
        with output:
            size = 0
            while chunk := file.file.read(256 * 1024):
                size += len(chunk)
                if size > MAX_PDF_SIZE:
                    raise HTTPException(413, "PDF file is too large")
                output.write(chunk)
        return storage.upsert_paper(paper_id, title, str(pdf_path), status="uploaded")
    except BaseException:
        pdf_path.unlink(missing_ok=True)
        raise


@router.get("/{paper_id}")
async def get_paper(paper_id: str) -> dict:
    storage = get_storage()
    paper = storage.get_paper(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    capability_card = None
    card_path = paper.get("card_path")
    if card_path and Path(card_path).exists():
        try:
            capability_card = json.loads(Path(card_path).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            capability_card = None
    return {"paper": paper, "capability_card": capability_card}


@router.patch("/{paper_id}")
async def update_paper(paper_id: str, req: PaperUpdate) -> dict:
    storage = get_storage()
    paper = storage.get_paper(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    if req.title:
        storage.update_paper_title(paper_id, req.title)
    return storage.get_paper(paper_id)


@router.delete("/{paper_id}")
async def delete_paper(paper_id: str) -> dict:
    storage = get_storage()
    paper = storage.get_paper(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")

    pdf_path = Path(paper["pdf_path"])
    if pdf_path.exists():
        pdf_path.unlink()

    card_path = paper.get("card_path")
    if card_path and Path(card_path).exists():
        Path(card_path).unlink()

    storage.delete_paper(paper_id)
    return {"status": "deleted", "paper_id": paper_id}


@router.get("/{paper_id}/pdf")
async def download_pdf(paper_id: str) -> FileResponse:
    storage = get_storage()
    paper = storage.get_paper(paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found")
    pdf_path = Path(paper["pdf_path"])
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="PDF file not found")
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=f"{paper_id}.pdf",
    )
