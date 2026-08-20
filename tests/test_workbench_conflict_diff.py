from __future__ import annotations

import threading

from fastapi.testclient import TestClient

from api.main import create_app


def _seed_app(storage, name: str = "app"):
    run = storage.create_run(f"run_{name}", "Run", status="active")
    app_path = storage.apps_dir / name
    (app_path / "app").mkdir(parents=True)
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 'one'; }\n", encoding="utf-8")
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
    (app_path / "app" / "extra.ts").write_text("export const extra = 1;\n", encoding="utf-8")
    second = storage.create_workspace_revision(run["id"], app_id, "user", app_path)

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


def test_write_file_requires_base_revision_id_field(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    # Missing base_revision_id field is a 422, not a silent bypass.
    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "no precondition"},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 422


def test_write_file_null_base_revision_conflicts_when_revision_exists(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "user change", "base_revision_id": None},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 409
    detail = resp.json()["detail"]
    assert detail["code"] == "workspace_revision_conflict"
    assert detail["current_revision_id"] == first["id"]
    assert detail["base_revision_id"] is None
    # On-disk content untouched.
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8").endswith("'one'; }\n")


def test_write_file_conflict_on_stale_base_revision(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    (app_path / "app" / "page.tsx").write_text("agent change", encoding="utf-8")
    storage.create_workspace_revision(run["id"], app_id, "generator", app_path)

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "user change", "base_revision_id": first["id"]},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 409
    detail = resp.json()["detail"]
    assert detail["code"] == "workspace_revision_conflict"
    assert detail["current_revision_id"] != first["id"]
    assert detail["base_revision_id"] == first["id"]
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") == "agent change"


def test_write_file_saves_with_matching_base_revision(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "user change", "base_revision_id": first["id"]},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 200
    assert resp.json()["saved"] is True
    new_rev = resp.json()["revision_id"]
    assert new_rev is not None
    rev = storage.get_workspace_revision(new_rev)
    assert rev["source"] == "user"
    # read_file surfaces the current head revision id.
    read = client.get(f"/api/apps/{app_id}/files/app/page.tsx", params={"run_id": run["id"]})
    assert read.json()["current_revision_id"] == new_rev


def test_write_file_force_overrides_conflict(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    (app_path / "app" / "page.tsx").write_text("agent change", encoding="utf-8")
    storage.create_workspace_revision(run["id"], app_id, "generator", app_path)

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "forced user change", "base_revision_id": first["id"], "force": True},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 200
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") == "forced user change"


def test_concurrent_saves_same_base_resolve_to_one_success_one_conflict(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    # Both requests carry the same base revision. The workspace mutation lock
    # serializes them; exactly one succeeds and the other 409s.
    results: list[int] = []
    barrier = threading.Barrier(2)

    def worker(content: str) -> None:
        barrier.wait()
        resp = client.put(
            f"/api/apps/{app_id}/files/app/page.tsx",
            json={"content": content, "base_revision_id": first["id"]},
            params={"run_id": run["id"]},
        )
        results.append(resp.status_code)

    t1 = threading.Thread(target=worker, args=("first writer",))
    t2 = threading.Thread(target=worker, args=("second writer",))
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    assert sorted(results) == [200, 409]
    # The on-disk content must be exactly one of the two writers' contents,
    # never a torn interleave.
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") in {"first writer", "second writer"}


def test_save_emits_file_changed_and_artifact_updated(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    resp = client.put(
        f"/api/apps/{app_id}/files/app/page.tsx",
        json={"content": "// prelude\nexport default function Page() { return 'one'; }\n", "base_revision_id": first["id"]},
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 200

    events = storage.list_run_events(run["id"])
    types = [e["type"] for e in events]
    assert "file.changed" in types
    assert "artifact.updated" in types

    # §8.6: the artifact.updated change-set payload carries the real
    # changed_files, additions/deletions and a summary — additions/deletions
    # must not be hardcoded zero for a non-empty diff.
    updated = next(e for e in events if e["type"] == "artifact.updated")
    data = updated["data"].get("data", {}) if isinstance(updated["data"], dict) else {}
    assert data["source"] == "user"
    assert data["changed_files"] == ["app/page.tsx"]
    assert data["additions"] == 1
    assert data["deletions"] == 0
    assert isinstance(data["summary"], str) and "1 file" in data["summary"]


def test_restore_emits_change_set_with_real_stats(storage):
    run, app_path, app_id, first = _seed_app(storage)
    client = TestClient(create_app())

    # Create a user revision, then a generator revision that rewrites the file.
    (app_path / "app" / "page.tsx").write_text("export const v = 2;\n", encoding="utf-8")
    storage.create_workspace_revision(run["id"], app_id, "user", app_path)
    rev1 = storage.list_workspace_revisions(app_id)[0]["id"]

    (app_path / "app" / "page.tsx").write_text("export const v = 3;\n", encoding="utf-8")
    storage.create_workspace_revision(run["id"], app_id, "generator", app_path)

    resp = client.post(
        f"/api/apps/{app_id}/revisions/{rev1}/restore",
        params={"run_id": run["id"]},
    )
    assert resp.status_code == 200

    events = storage.list_run_events(run["id"])
    updated = next(e for e in events if e["type"] == "artifact.updated")
    data = updated["data"].get("data", {}) if isinstance(updated["data"], dict) else {}
    assert data["source"] == "restore"
    assert data["changed_files"] == ["app/page.tsx"]
    assert data["additions"] >= 1
    assert data["deletions"] >= 1
    assert "1 file" in data["summary"]
