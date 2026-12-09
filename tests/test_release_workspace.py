"""Publication regressions for the browser-facing workspace contracts."""

import asyncio
import io
import zipfile
from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.routes import apps
from paperforge.storage.workspace_files import MAX_FILE_SIZE


@pytest.fixture
def workspace(storage):
    run = storage.create_run("release", "Release")
    root = storage.apps_dir / "example"
    root.mkdir()
    (root / "readme.md").write_text("original", encoding="utf-8")
    (root / "package.json").write_text("{}", encoding="utf-8")
    app = storage.save_artifact(run["id"], "nextjs_app", {}, {"app_path": str(root)})
    revision = storage.create_workspace_revision(run["id"], app, "generator", root)
    storage.save_sandbox("release_box", run["id"], str(root), status="running")
    return root, app, revision["id"]


def test_archive_assets_and_unicode_download(workspace):
    root, app, _ = workspace
    client = TestClient(create_app())
    name = "图 #1.md"
    (root / name).write_text("paper", encoding="utf-8")
    (root / "cover.png").write_bytes(b"\x89PNG")
    (root / "empty").mkdir()
    (root / "node_modules").mkdir()
    (root / "node_modules" / "skip.js").touch()
    download = client.get("/api/files/sandboxes/release_box/files/" + quote(name) + "/download")
    assert download.content == b"paper"
    assert "attachment" in download.headers["content-disposition"]
    for prefix in [f"/api/apps/{app}", "/api/files/sandboxes/release_box"]:
        archive = client.get(prefix + "/download")
        with zipfile.ZipFile(io.BytesIO(archive.content)) as zipped:
            assert set(zipped.namelist()) == {name, "cover.png", "readme.md", "package.json", "empty/"}


@pytest.mark.parametrize("damaged", ["missing", "corrupt"])
def test_unreadable_snapshot_preserves_live_files(storage, workspace, damaged):
    root, app, revision = workspace
    path = Path(storage.get_workspace_revision(revision)["snapshot_path"])
    if damaged == "missing":
        path.unlink()
    else:
        path.write_text("{", encoding="utf-8")
    resp = TestClient(create_app()).post(f"/api/apps/{app}/revisions/{revision}/restore")
    assert resp.status_code == 503
    assert (root / "readme.md").read_text() == "original"
    assert storage.head_workspace_revision(app) == revision


def test_restore_only_changes_versioned_files(storage, workspace):
    root, app, revision = workspace
    (root / "asset.bin").write_bytes(b"\0\xff")
    (root / "large.txt").write_bytes(b"x" * (MAX_FILE_SIZE + 1))
    (root / "later.ts").write_text("added")
    resp = TestClient(create_app()).post(f"/api/apps/{app}/revisions/{revision}/restore")
    assert resp.status_code == 200
    assert not (root / "later.ts").exists()
    assert (root / "asset.bin").read_bytes() == b"\0\xff"
    assert (root / "large.txt").stat().st_size == MAX_FILE_SIZE + 1


@pytest.mark.parametrize("action", ["rename", "delete"])
def test_failed_revision_keeps_entire_directory(storage, workspace, monkeypatch, action):
    root, app, revision = workspace
    assets = root / "assets"
    (assets / "empty").mkdir(parents=True)
    (assets / "logo.png").write_bytes(b"\xff")
    def unavailable(*args, **kwargs):
        raise OSError("storage unavailable")
    monkeypatch.setattr(storage, "create_workspace_revision", unavailable)
    client = TestClient(create_app(), raise_server_exceptions=False)
    url = f"/api/apps/{app}/entries/assets"
    response = client.patch(url, json={"new_path": "new/location"}) if action == "rename" else client.delete(url)
    assert response.status_code == 500
    assert (assets / "logo.png").read_bytes() == b"\xff"
    assert (assets / "empty").is_dir()
    assert not (root / "new").exists()
    assert storage.head_workspace_revision(app) == revision


def test_legacy_sandbox_write_updates_app_revision(storage, workspace):
    root, app, initial = workspace
    client = TestClient(create_app())
    resp = client.put("/api/files/sandboxes/release_box/files/readme.md", json={"content": "edited"})
    assert resp.status_code == 200
    opened = client.get(f"/api/apps/{app}/files/readme.md").json()
    assert opened["current_revision_id"] != initial
    assert opened["content"] == "edited"


async def test_parallel_checks_use_independent_revision_copies(workspace, monkeypatch):
    root, app, revision = workspace
    both_started = asyncio.Barrier(2)
    checked = []
    async def check(_cmd, directory, _timeout, extra_env):
        checked.append(directory)
        await asyncio.wait_for(both_started.wait(), timeout=5)
        assert (directory / "readme.md").read_text() == "original"
        return True, "", ""
    monkeypatch.setattr(apps, "_exec", check)
    reports = await asyncio.gather(*(apps.run_incremental_checks(app, apps.CheckRequest(revision_id=revision)) for _ in range(2)))
    assert all(report["status"] == "passed" for report in reports)
    assert len(set(checked)) == 2
    assert not any(directory.exists() for directory in checked)


def test_parallel_pdf_uploads_keep_distinct_files(storage):
    from concurrent.futures import ThreadPoolExecutor

    def upload(index):
        body = b"%PDF-1.7\n" + str(index).encode()
        client = TestClient(create_app())
        try:
            response = client.post("/api/library/upload", files={"file": ("Study.pdf", body, "application/pdf")})
            assert response.status_code == 200
            paper = response.json()
            assert Path(paper["pdf_path"]).read_bytes() == body
            return paper["paper_id"]
        finally:
            client.close()

    with ThreadPoolExecutor(max_workers=3) as pool:
        assert set(pool.map(upload, range(3))) == {"study", "study_2", "study_3"}


async def test_incremental_check_reports_real_typescript_error(storage, workspace):
    root, app, _ = workspace
    (root / "tsconfig.json").write_text('{"compilerOptions":{"strict":true},"files":["main.ts"]}')
    (root / "main.ts").write_text('const answer: number = "forty-two";')
    revision = storage.create_workspace_revision("release", app, "user", root)
    report = await apps.run_incremental_checks(app, apps.CheckRequest(revision_id=revision["id"]))
    assert report["status"] == "failed"
    assert "TS2322" in report["checks"]["stdout"]


@pytest.mark.parametrize("protected", [False, True])
def test_restore_file_over_nested_directory(storage, workspace, protected):
    root, app, revision = workspace
    replaced = root / "readme.md"
    replaced.unlink()
    child = replaced / "nested" / "child.txt"
    child.parent.mkdir(parents=True)
    child.write_text("later")
    if protected:
        (replaced / "logo.bin").write_bytes(b"\0\xff")
    response = TestClient(create_app()).post(f"/api/apps/{app}/revisions/{revision}/restore")
    if protected:
        assert response.status_code == 409
        assert child.read_text() == "later"
        assert (replaced / "logo.bin").read_bytes() == b"\0\xff"
    else:
        assert response.status_code == 200
        assert replaced.read_text() == "original"


def test_editor_rejects_binary_text_without_changing_revision(storage, workspace):
    root, app, revision = workspace
    client = TestClient(create_app())
    response = client.put(f"/api/apps/{app}/files/readme.md", json={
        "content": "a\0b", "base_revision_id": revision,
    })
    assert response.status_code == 415
    assert (root / "readme.md").read_text() == "original"
    assert storage.head_workspace_revision(app) == revision
