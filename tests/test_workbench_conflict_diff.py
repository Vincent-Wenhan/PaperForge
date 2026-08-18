from __future__ import annotations

from fastapi.testclient import TestClient

from api.main import create_app


def _seed_app(storage, name: str = "app"):
    run = storage.create_run(f"run_{name}", "Run", status="active")
    app_path = storage.apps_dir / name
    (app_path / "app").mkdir(parents=True)
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 'one'; }", encoding="utf-8")
    artifact_id = storage.save_artifact(
        run["id"],
        "nextjs_app",
        {"app_path": str(app_path)},
        {"app_path": str(app_path)},
    )
    first = storage.create_workspace_revision(run["id"], artifact_id, "generator", app_path)
    return run, app_path, artifact_id, first


def test_revision_diff_returns_unified_patch_and_counts(storage):
    run, app_path, app_id, first = _seed_app(storage)
    # Add a brand-new file: pure addition, no deletion.
    (app_path / "app" / "extra.ts").write_text("export const extra = 1;\n", encoding="utf-8")
    second = storage.create_workspace_revision(run["id"], app_id, "user_edit", app_path)

    client = TestClient(create_app())
    resp = client.get(f"/api/apps/{app_id}/revisions/{second['id']}/diff", params={"run_id": run["id"]})
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["revision_id"] == second["id"]
    files = payload["files"]
    assert len(files) == 1
    f = files[0]
    assert f["path"] == "app/extra.ts"
    assert f["status"] == "added"
    assert f["additions"] == 1
    assert f["deletions"] == 0
    assert f["patch"].startswith("--- a/app/extra.ts")
    assert "+export const extra = 1;" in f["patch"]


def test_write_file_conflict_on_stale_base_revision(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    # Simulate the agent moving the workspace forward before the user saves.
    (app_path / "app" / "page.tsx").write_text("agent change", encoding="utf-8")
    storage.create_workspace_revision(run["id"], app_id, "generator", app_path)

    # The user still holds `first` as their base revision.
    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "user change", "base_revision_id": first["id"]},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 409
    detail = resp.json()["detail"]
    assert detail["code"] == "workspace_revision_conflict"
    assert detail["current_revision_id"] != first["id"]
    # The on-disk content is untouched — the agent's version wins.
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") == "agent change"


def test_write_file_saves_without_precondition(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "no precondition"},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 200
    assert resp.json()["saved"] is True


def test_save_emits_file_changed_and_artifact_updated(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "new content"},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 200

    events = storage.list_run_events(run["id"])
    types = [e["type"] for e in events]
    assert "file.changed" in types
    assert "artifact.updated" in types
