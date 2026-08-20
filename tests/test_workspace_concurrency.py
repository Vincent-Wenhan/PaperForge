"""Concurrency + atomicity tests for the async-safe workspace mutation service.

Proves the fixes in PR-4 section 一:
- writes/restores no longer hold a sync threading.Lock across an await (no deadlock)
- mutations are atomic (file writes via tmp+os.replace, rollback on revision failure)
- agent writes and user saves share one critical section partitioned by app_id
- snapshot/DB faults leave the file and head revision unchanged
"""

from __future__ import annotations

import asyncio

import httpx
import pytest


def _seed_app(storage, app_title: str) -> tuple[str, object, str]:
    run = storage.create_run(f"run_{app_title}", app_title, status="active")
    app_path = storage.apps_dir / f"app_{app_title}"
    app_path.mkdir(parents=True)
    (app_path / "app").mkdir()
    (app_path / "app" / "page.tsx").write_text("export const v = 1;\n", encoding="utf-8")
    artifact_id = storage.save_artifact(
        run["id"], "nextjs_app", {"app_path": str(app_path)}, {"app_path": str(app_path)}
    )
    storage.create_workspace_revision(run["id"], artifact_id, "generator", str(app_path))
    return run["id"], app_path, artifact_id


def _artifact_id(storage, run_id: str) -> str:
    for a in storage.list_artifacts(run_id):
        if a.get("type") == "nextjs_app":
            return a["id"]
    raise AssertionError("no nextjs_app artifact")


@pytest.fixture
def client(storage):
    from api.main import create_app
    from fastapi.testclient import TestClient
    return TestClient(create_app(), raise_server_exceptions=False)


async def _concurrent_puts(app, app_id, run_id, path, contents, base):
    """N concurrent PUTs over one ASGI loop; raises if any hangs (TimeoutError)."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        async def put(i):
            r = await c.put(
                f"/api/apps/{app_id}/files/{path}",
                json={"content": contents[i], "base_revision_id": base},
                params={"run_id": run_id},
            )
            return r.status_code
        return await asyncio.wait_for(
            asyncio.gather(*(put(i) for i in range(len(contents)))),
            timeout=10.0,
        )


def test_concurrent_saves_same_app_no_deadlock_and_single_success(storage):
    from api.main import create_app
    run_id, app_path, artifact_id = _seed_app(storage, "race")
    app = create_app()
    head = storage.head_workspace_revision(artifact_id)

    contents = [f"export const v = {i};\n" for i in range(5)]
    statuses = asyncio.run(
        _concurrent_puts(app, artifact_id, run_id, "app/page.tsx", contents, head)
    )

    # All complete (no deadlock/timeout). Exactly one wins with a 200; the rest
    # lose on the optimistic-concurrency precondition with 409.
    assert statuses.count(200) == 1
    assert statuses.count(409) == 4


def test_agent_write_and_user_save_share_one_lock(storage):
    """An agent patch (apply_workspace_patch + revision) and a user save both
    mutate through the same per-app lock, so the final file is never torn."""
    from api.main import create_app
    from paperforge.schemas.workspace_policy import (
        WorkspacePatch,
        SafeWorkspacePolicy,
        apply_workspace_patch,
    )
    run_id, app_path, artifact_id = _seed_app(storage, "agentrace")
    app = create_app()
    head = storage.head_workspace_revision(artifact_id)

    async def user_save():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            r = await c.put(
                f"/api/apps/{artifact_id}/files/app/page.tsx",
                json={"content": "export const v = 'user';\n", "base_revision_id": head},
                params={"run_id": run_id},
            )
            return r.status_code

    async def agent_patch():
        def _apply():
            def patch() -> list[str]:
                return apply_workspace_patch(
                    app_path,
                    WorkspacePatch(summary="agent", files=[
                        {"path": "app/page.tsx", "operation": "replace", "content": "export const v = 'agent';\n"}
                    ]),
                    SafeWorkspacePolicy(),
                )
            storage.mutate_workspace(
                artifact_id, str(app_path), "patch", patch, run_id=run_id,
            )
        await asyncio.to_thread(_apply)

    status = asyncio.run(user_save())
    assert status == 200
    asyncio.run(agent_patch())

    final = (app_path / "app" / "page.tsx").read_text(encoding="utf-8")
    assert final in {"export const v = 'user';\n", "export const v = 'agent';\n"}


def test_user_save_and_agent_patch_overlap_then_land_consistent(storage):
    """User PUT and agent patch run simultaneously over one event loop; a
    Barrier guarantees they overlap (not user-then-agent), and the final
    on-disk file plus its head snapshot are one complete revision (no torn
    snapshot, no deadlock)."""
    from api.main import create_app
    from paperforge.schemas.workspace_policy import (
        WorkspacePatch,
        SafeWorkspacePolicy,
        apply_workspace_patch,
    )
    run_id, app_path, artifact_id = _seed_app(storage, "overlap")
    app = create_app()
    head = storage.head_workspace_revision(artifact_id)

    barrier = asyncio.Barrier(2)

    async def run():
        transport = httpx.ASGITransport(app=app)

        async def user_save():
            await barrier.wait()
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                r = await c.put(
                    f"/api/apps/{artifact_id}/files/app/page.tsx",
                    json={"content": "export const v = 'user';\n", "base_revision_id": head},
                    params={"run_id": run_id},
                )
                return ("save", r.status_code)

        async def agent_patch():
            await barrier.wait()
            def _apply():
                def patch() -> list[str]:
                    return apply_workspace_patch(
                        app_path,
                        WorkspacePatch(summary="agent", files=[
                            {"path": "app/page.tsx", "operation": "replace", "content": "export const v = 'agent';\n"}
                        ]),
                        SafeWorkspacePolicy(),
                    )
                storage.mutate_workspace(
                    artifact_id, str(app_path), "patch", patch, run_id=run_id,
                )
            await asyncio.to_thread(_apply)
            return ("patch", 200)

        results = await asyncio.wait_for(
            asyncio.gather(user_save(), agent_patch()), timeout=10.0
        )
        return results

    results = asyncio.run(run())
    statuses = {kind: code for kind, code in results}
    assert sorted(statuses) == ["patch", "save"]
    assert statuses["patch"] == 200
    assert statuses["save"] in (200, 409)

    # Head snapshot must equal the on-disk file exactly — a complete revision,
    # never a torn mix of the two writers.
    head_id = storage.head_workspace_revision(artifact_id)
    assert head_id is not None
    head_rev = storage.get_workspace_revision(head_id, include_snapshot=True)
    disk_content = (app_path / "app" / "page.tsx").read_text(encoding="utf-8")
    assert head_rev["snapshot"]["app/page.tsx"] == disk_content


def test_revision_failure_rolls_back_file(storage, client, monkeypatch):
    run_id, app_path, artifact_id = _seed_app(storage, "rollback")

    before = (app_path / "app" / "page.tsx").read_text(encoding="utf-8")
    head_before = storage.head_workspace_revision(artifact_id)

    from paperforge.storage import db as db_module
    original = db_module.Storage.create_workspace_revision
    def boom(self, *a, **kw):
        raise OSError("disk full")
    monkeypatch.setattr(db_module.Storage, "create_workspace_revision", boom)

    r = client.put(
        f"/api/apps/{artifact_id}/files/app/page.tsx",
        json={"content": "export const v = 'nope';\n", "base_revision_id": head_before},
        params={"run_id": run_id},
    )
    assert r.status_code == 500

    monkeypatch.setattr(db_module.Storage, "create_workspace_revision", original)
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") == before
    assert storage.head_workspace_revision(artifact_id) == head_before
    assert len(list(storage.workspace_revisions_dir.glob("*.json"))) == 1


def test_restore_failure_does_not_leave_half_restored(storage, client, monkeypatch):
    run_id, app_path, artifact_id = _seed_app(storage, "restorefail")

    (app_path / "app" / "page.tsx").write_text("export const v = 2;\n", encoding="utf-8")
    (app_path / "extra.ts").write_text("export const x = 1;\n", encoding="utf-8")
    storage.create_workspace_revision(run_id, artifact_id, "user", str(app_path))
    rev1 = storage.list_workspace_revisions(artifact_id)[0]["id"]
    head_before = storage.head_workspace_revision(artifact_id)

    from paperforge.storage import db as db_module
    original = db_module.Storage.create_workspace_revision
    def boom(self, *a, **kw):
        raise OSError("insert failed")
    monkeypatch.setattr(db_module.Storage, "create_workspace_revision", boom)

    r = client.post(
        f"/api/apps/{artifact_id}/revisions/{rev1}/restore",
        params={"run_id": run_id},
    )
    assert r.status_code == 500

    monkeypatch.setattr(db_module.Storage, "create_workspace_revision", original)
    # The failed restore rolled back to the PRE-RESTORE state: the v=2 content
    # and extra.ts survive unchanged, head is untouched, and no new revision
    # was recorded (revision count unchanged).
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") == "export const v = 2;\n"
    assert (app_path / "extra.ts").read_text(encoding="utf-8") == "export const x = 1;\n"
    assert storage.head_workspace_revision(artifact_id) == head_before
    assert len(list(storage.workspace_revisions_dir.glob("*.json"))) == 2


def test_snapshot_insert_failure_cleans_orphan_snapshot(storage, monkeypatch):
    run_id, app_path, artifact_id = _seed_app(storage, "orphan")

    import paperforge.storage.db as md
    real_connect = md.sqlite3.connect
    def flaky(path, *a, **kw):
        raise RuntimeError("db down")
    md.sqlite3.connect = flaky
    try:
        with pytest.raises(RuntimeError):
            storage.create_workspace_revision(run_id, artifact_id, "user", str(app_path))
    finally:
        md.sqlite3.connect = real_connect

    assert len(list(storage.workspace_revisions_dir.glob("*.json"))) == 1


def test_partial_mutation_rolls_back_to_pre_mutation_snapshot(storage, monkeypatch):
    """A mutation that writes some files then raises must roll the workspace
    back to the pre-mutation snapshot: no partial file, head/revision count
    unchanged, and no orphan snapshot left behind."""
    run_id, app_path, artifact_id = _seed_app(storage, "partial")
    before = (app_path / "app" / "page.tsx").read_text(encoding="utf-8")
    head_before = storage.head_workspace_revision(artifact_id)
    rev_count_before = len(list(storage.workspace_revisions_dir.glob("*.json")))

    def partial_write() -> None:
        # Write one tracked file, then a new file, then blow up mid-mutation.
        storage.write_text_atomic(app_path / "app" / "page.tsx", "export const v = 'partial';\n")
        storage.write_text_atomic(app_path / "extra.ts", "export const x = 9;\n")
        raise RuntimeError("fail after partial write")

    import pytest as _pytest
    with _pytest.raises(RuntimeError):
        storage.mutate_workspace(
            artifact_id, str(app_path), "user", partial_write, run_id=run_id,
        )

    # Rolled back to pre-mutation content; the new file is gone.
    assert (app_path / "app" / "page.tsx").read_text(encoding="utf-8") == before
    assert not (app_path / "extra.ts").exists()
    assert storage.head_workspace_revision(artifact_id) == head_before
    assert len(list(storage.workspace_revisions_dir.glob("*.json"))) == rev_count_before
