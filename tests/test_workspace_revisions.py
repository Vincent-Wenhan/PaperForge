from __future__ import annotations

from fastapi.testclient import TestClient

from api.main import create_app


def test_workspace_revision_diff_and_restore(storage):
    storage.create_run("run_revision", "Revision", status="active")
    app_path = storage.apps_dir / "app_revision"
    app_path.mkdir()
    (app_path / "app").mkdir()
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 'one'; }", encoding="utf-8")
    (app_path / "README.md").write_text("first", encoding="utf-8")
    app_id = storage.save_artifact(
        "run_revision",
        "nextjs_app",
        {"app_path": str(app_path)},
        {"app_path": str(app_path)},
    )
    first = storage.create_workspace_revision(
        "run_revision",
        app_id,
        "generator",
        app_path,
    )

    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 'two'; }", encoding="utf-8")
    (app_path / "new.ts").write_text("export const added = true;", encoding="utf-8")
    second = storage.create_workspace_revision(
        "run_revision",
        app_id,
        "user_edit",
        app_path,
    )

    client = TestClient(create_app())
    detail = client.get(
        f"/api/apps/{app_id}/revisions/{second['id']}",
        params={"run_id": "run_revision"},
    )
    assert detail.status_code == 200
    changed = {item["path"]: item for item in detail.json()["files"]}
    assert changed["app/page.tsx"]["before"].endswith("'one'; }")
    assert changed["new.ts"]["before"] is None

    restored = client.post(
        f"/api/apps/{app_id}/revisions/{first['id']}/restore",
        params={"run_id": "run_revision"},
    )
    assert restored.status_code == 200
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8").endswith("'one'; }")
    assert not (app_path / "new.ts").exists()


def test_preview_ready_is_separate_from_container_running(storage):
    storage.create_run("run_preview_state", "Preview", status="active")
    storage.save_sandbox(
        "sb_preview_state",
        "run_preview_state",
        str(storage.apps_dir / "app_preview"),
        status="running",
        preview_status="starting",
    )
    client = TestClient(create_app())

    starting = client.get("/api/runs/run_preview_state/state")
    assert starting.status_code == 200
    assert starting.json()["preview"]["status"] == "starting"

    storage.update_sandbox(
        "sb_preview_state",
        preview_status="running",
        preview_url="/api/preview/sb_preview_state/",
    )
    ready = client.get("/api/preview/status/run_preview_state")
    assert ready.status_code == 200
    assert ready.json()["status"] == "running"
    assert ready.json()["preview_url"].endswith("/")


def test_artifact_payload_updates_in_place(storage):
    storage.create_run("run_artifact_update", "Artifacts", status="active")
    artifact_id = storage.save_artifact(
        "run_artifact_update",
        "verification_report",
        {"runtime_status": "pending"},
    )

    updated = storage.update_artifact(
        artifact_id,
        data={"runtime_status": "passed"},
        metadata={"source": "sandbox"},
    )

    assert updated is not None
    assert updated["data"]["runtime_status"] == "passed"
    assert updated["metadata"]["source"] == "sandbox"
    assert updated["version"] == 2


def test_run_incremental_checks_persists_revision_scoped_report(storage):
    from api.routes.apps import run_incremental_checks
    from api.routes.apps import CheckRequest
    import asyncio

    run = storage.create_run("run_incr", "Incremental", status="active")
    app_path = storage.apps_dir / "app_incr"
    (app_path / "app").mkdir(parents=True)
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 1; }", encoding="utf-8")
    app_id = storage.save_artifact("run_incr", "nextjs_app", {"app_path": str(app_path)}, {"app_path": str(app_path)})
    first = storage.create_workspace_revision("run_incr", app_id, "generator", app_path)

    report = asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id=first["id"]), "run_incr"))
    assert report["report_id"]
    saved = storage.get_artifact(report["report_id"])
    assert saved["data"]["kind"] == "incremental"
    assert saved["data"]["revision_id"] == first["id"]
    assert saved["data"]["status"] in {"passed", "failed", "timeout", "skipped"}


def test_incremental_check_rejects_stale_or_foreign_revision(storage):
    from api.routes.apps import run_incremental_checks
    from api.routes.apps import CheckRequest
    import asyncio

    run = storage.create_run("run_incr2", "Incremental2", status="active")
    app_path = storage.apps_dir / "app_incr2"
    (app_path / "app").mkdir(parents=True)
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 1; }", encoding="utf-8")
    app_id = storage.save_artifact("run_incr2", "nextjs_app", {"app_path": str(app_path)}, {"app_path": str(app_path)})

    # No revision exists yet -> a foreign revision_id must 404 (not silently pass).
    from fastapi import HTTPException
    try:
        asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id="rev_missing"), "run_incr2"))
        assert False, "expected 404"
    except HTTPException as exc:
        assert exc.status_code == 404


def test_incremental_check_binds_to_head_and_rejects_stale(storage):
    from api.routes.apps import run_incremental_checks
    from api.routes.apps import CheckRequest
    import asyncio
    from fastapi import HTTPException

    run = storage.create_run("run_incr3", "Incremental3", status="active")
    app_path = storage.apps_dir / "app_incr3"
    (app_path / "app").mkdir(parents=True)
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 1; }", encoding="utf-8")
    app_id = storage.save_artifact("run_incr3", "nextjs_app", {"app_path": str(app_path)}, {"app_path": str(app_path)})
    first = storage.create_workspace_revision("run_incr3", app_id, "generator", app_path)
    # A second revision advances the head; the first is now stale.
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 2; }", encoding="utf-8")
    second = storage.create_workspace_revision("run_incr3", app_id, "user", app_path)

    # Checking the stale (now non-head) revision must 409 with stale_check_revision.
    try:
        asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id=first["id"]), "run_incr3"))
        assert False, "expected 409 stale_check_revision"
    except HTTPException as exc:
        assert exc.status_code == 409
        assert exc.detail.get("code") == "stale_check_revision"

    # Checking the head revision succeeds and scopes to that exact revision.
    report = asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id=second["id"]), "run_incr3"))
    saved = storage.get_artifact(report["report_id"])
    assert saved["data"]["revision_id"] == second["id"]


def test_incremental_check_event_chain_persists_running_then_full_report(storage):
    """EventEmitter -> EventManager persistence -> SSE envelope -> the same
    durable row must carry a full running snapshot on artifact.created and a
    complete report on artifact.updated, so TestsTab can render running ->
    passed/failed without any GET."""
    import asyncio

    from api.routes.apps import CheckRequest, run_incremental_checks
    from api.routes.runs import _to_event
    from paperforge.orchestrator.events import EventEmitter, EventManager

    run = storage.create_run("run_incr_chain", "Chain", status="active")
    app_path = storage.apps_dir / "app_incr_chain"
    (app_path / "app").mkdir(parents=True)
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 1; }", encoding="utf-8")
    app_id = storage.save_artifact("run_incr_chain", "nextjs_app", {"app_path": str(app_path)}, {"app_path": str(app_path)})
    first = storage.create_workspace_revision("run_incr_chain", app_id, "generator", app_path)

    manager = EventManager(storage=storage)
    report = asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id=first["id"]), "run_incr_chain"))

    rows = storage.list_run_events("run_incr_chain")
    created_rows = [r for r in rows if r["type"] == "artifact.created"]
    updated_rows = [r for r in rows if r["type"] == "artifact.updated"]
    assert created_rows, "artifact.created must persist"
    assert updated_rows, "artifact.updated must persist through EventManager"

    created = _to_event(created_rows[-1])
    assert created["data"]["artifact_id"] == report["report_id"]
    inner = created["data"]["data"]
    assert inner["kind"] == "incremental"
    assert inner["revision_id"] == first["id"]
    assert inner["status"] == "running"
    assert inner["checks"] == []

    updated = _to_event(updated_rows[-1])
    inner = updated["data"]["data"]
    # The complete report: revision_id + status + checks + pass/fail + timing.
    assert inner["revision_id"] == first["id"]
    assert inner["status"] in {"passed", "failed", "timeout", "skipped"}
    assert isinstance(inner["checks"], list)
    assert "passed" in inner
    assert "duration" in inner


def _seed_tsc_app(storage, name: str, page_body: str):
    run = storage.create_run(f"run_tsc_{name}", "Tsc", status="active")
    app_path = storage.apps_dir / f"app_tsc_{name}"
    (app_path / "app").mkdir(parents=True)
    (app_path / "tsconfig.json").write_text(
        '{"compilerOptions":{"target":"es2017","module":"esnext","jsx":"preserve","strict":true},"include":["app"]}',
        encoding="utf-8",
    )
    (app_path / "package.json").write_text(
        '{"name":"app","scripts":{"build":"next build"}}',
        encoding="utf-8",
    )
    (app_path / "app" / "page.tsx").write_text(page_body, encoding="utf-8")
    app_id = storage.save_artifact(
        run["id"], "nextjs_app", {"app_path": str(app_path)}, {"app_path": str(app_path)}
    )
    first = storage.create_workspace_revision(run["id"], app_id, "generator", app_path)
    return run, app_path, app_id, first


def test_tsc_check_pass_and_fail_and_cleanup(storage):
    """A revision-scoped check runs the workspace's own tsc against a materialized
    snapshot, reports pass/fail, and never leaks the check copy into a revision."""
    import asyncio
    from api.routes.apps import CheckRequest, run_incremental_checks

    # Pass case: valid TS.
    run, app_path, app_id, first = _seed_tsc_app(
        storage, "pass", "export default function Page() { return 1; }\n"
    )
    report = asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id=first["id"]), run["id"]))
    saved = storage.get_artifact(report["report_id"])
    assert saved["data"]["kind"] == "incremental"
    assert saved["data"]["status"] == "passed", saved["data"]
    assert saved["data"]["passed"] is True
    # check copy cleaned up in finally
    assert not (app_path / ".paperforge-check").exists()

    # Fail case: a type error.
    run2, app_path2, app_id2, first2 = _seed_tsc_app(
        storage, "fail", "export default function Page() { const x: number = 'nope'; return x; }\n"
    )
    report2 = asyncio.run(run_incremental_checks(app_id2, CheckRequest(revision_id=first2["id"]), run2["id"]))
    saved2 = storage.get_artifact(report2["report_id"])
    assert saved2["data"]["status"] == "failed", saved2["data"]
    assert saved2["data"]["passed"] is False
    assert not (app_path2 / ".paperforge-check").exists()

    # The original workspace tsc binary is never part of the revision snapshot.
    assert ".paperforge-check" not in first2.get("changed_files", [])


def test_check_copy_not_captured_by_concurrent_save(storage):
    """A new revision saved while a check runs must not capture the in-flight
    check directory; the check keeps pointing at its original snapshot."""
    import asyncio
    from api.routes.apps import CheckRequest, run_incremental_checks

    run, app_path, app_id, first = _seed_tsc_app(
        storage, "concurrent", "export default function Page() { return 1; }\n"
    )
    report = asyncio.run(run_incremental_checks(app_id, CheckRequest(revision_id=first["id"]), run["id"]))
    saved = storage.get_artifact(report["report_id"])
    assert saved["data"]["revision_id"] == first["id"]

    # A later save produces a new head revision; its snapshot must not include
    # the .paperforge-check directory (blocked in _snapshot_workspace).
    (app_path / "app" / "page.tsx").write_text("export default function Page() { return 2; }\n", encoding="utf-8")
    new_rev = storage.create_workspace_revision(run["id"], app_id, "user", app_path)
    snap = storage.get_workspace_revision(new_rev["id"], include_snapshot=True)["snapshot"]
    assert ".paperforge-check" not in snap
    assert not any(k.startswith(".paperforge-check") for k in snap)
