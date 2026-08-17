from __future__ import annotations

from fastapi.testclient import TestClient

from api.main import create_app


def test_run_state_contains_normalized_recovery_contract(storage):
    storage.create_run("run_state", "State", status="active")
    storage.add_message("run_state", "user", "hello")
    artifact_id = storage.save_artifact(
        "run_state",
        "nextjs_app",
        {"files": [{"path": "app/page.tsx", "content": "export default function Page() {}"}]},
        {"app_path": "server-owned"},
    )
    storage.save_sandbox("sb_old", "run_state", "/old", status="stopped")
    storage.save_sandbox("sb_new", "run_state", "/new", status="running")
    task = storage.create_task("run_state", title="Build", phase="generated")
    approval = storage.create_approval("run_state", "run_in_sandbox", {"artifact_id": artifact_id})
    event = storage.append_run_event(
        run_id="run_state",
        event_id="evt_state",
        event_type="preview.ready",
        data={"preview_url": "http://127.0.0.1:3999/", "sandbox_id": "sb_new"},
        task_id=task["id"],
    )

    client = TestClient(create_app())
    response = client.get("/api/runs/run_state/state")

    assert response.status_code == 200
    payload = response.json()
    assert payload["run"]["id"] == "run_state"
    assert payload["messages"][0]["public_id"].startswith("msg_")
    assert payload["artifacts"][0]["id"] == artifact_id
    assert payload["artifacts"][0]["data"]["files"][0]["path"] == "app/page.tsx"
    assert payload["sandbox"]["id"] == "sb_new"
    assert payload["tasks"][0]["id"] == task["id"]
    assert payload["pending_approvals"][0]["approval_id"] == approval["id"]
    assert payload["event_cursor"] == event["seq"]

    # Durable Activity events are returned for recovery, each normalized into
    # the v2 envelope shape with top-level task_id. Non-Activity event types
    # (such as task.phase.changed) are excluded from the projection.
    events = payload["events"]
    assert any(e["type"] == "preview.ready" for e in events)
    target = next(e for e in events if e["type"] == "preview.ready")
    assert target["task_id"] == task["id"]
    assert target["seq"] == event["seq"]
    assert target["data"]["preview_url"] == "http://127.0.0.1:3999/"
    assert all(e["type"] != "task.phase.changed" for e in events)


def test_activity_events_survive_thousand_noise_events(storage):
    """Activity events beyond the first 1000 rows of the raw stream must not be
    dropped: high-frequency deltas are filtered in SQL, then the filtered
    result is paged in full. Regression for the P1 hydration gap."""
    storage.create_run("run_noise", "Noise", status="active")
    task = storage.create_task("run_noise", title="Build", phase="generated")
    task_id = task["id"]

    # 1200 high-frequency noise events first (message.delta / build.log.delta).
    for i in range(1200):
        storage.append_run_event(
            run_id="run_noise",
            event_id=f"noise_{i}",
            event_type="message.delta" if i % 2 == 0 else "build.log.delta",
            data={"delta": f"chunk {i}"},
            task_id=task_id,
        )

    # Activity events appended after the noise, hence past the 1000-row window.
    preview = storage.append_run_event(
        run_id="run_noise",
        event_id="evt_preview",
        event_type="preview.ready",
        data={"preview_url": "http://127.0.0.1:3999/", "sandbox_id": "sb_1"},
        task_id=task_id,
    )
    file_changed = storage.append_run_event(
        run_id="run_noise",
        event_id="evt_file",
        event_type="file.changed",
        data={"path": "app/page.tsx"},
        task_id=task_id,
    )

    client = TestClient(create_app())
    response = client.get("/api/runs/run_noise/state")

    assert response.status_code == 200
    payload = response.json()
    events = payload["events"]

    # Noise never leaks into the Activity projection.
    event_types = {e["type"] for e in events}
    assert "message.delta" not in event_types
    assert "build.log.delta" not in event_types

    by_type = {e["type"]: e for e in events}
    assert by_type["preview.ready"]["seq"] == preview["seq"]
    assert by_type["preview.ready"]["task_id"] == task_id
    assert by_type["preview.ready"]["data"]["preview_url"] == "http://127.0.0.1:3999/"
    assert by_type["file.changed"]["seq"] == file_changed["seq"]
    assert by_type["file.changed"]["task_id"] == task_id
    assert by_type["file.changed"]["data"]["path"] == "app/page.tsx"

    # event_cursor remains the MAX(seq) over ALL events, noise included.
    assert payload["event_cursor"] == file_changed["seq"]

