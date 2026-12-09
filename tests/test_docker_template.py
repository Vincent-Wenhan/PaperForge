"""Real template/build/preview integration, enabled in the Docker CI job."""

import os
import shutil

import pytest

from paperforge.agents.nextjs_generator import TEMPLATE_DIR, write_safe_package_json
from paperforge.sandbox.build_runner import BuildRunner
from paperforge.sandbox.docker_runner import DockerSandboxManager


@pytest.mark.skipif(os.getenv("PAPERFORGE_TEST_DOCKER") != "1", reason="requires Docker and the sandbox image")
@pytest.mark.asyncio
async def test_template_build_and_preview(storage):
    workspace = storage.apps_dir / "ci-app"
    shutil.copytree(TEMPLATE_DIR, workspace)
    write_safe_package_json(workspace, {"app_id": "ci-app"})
    result = await BuildRunner().run(workspace)
    assert result.ok, result.errors
    assert result.install_succeeded and result.build_succeeded

    run = storage.create_run("docker-ci", "Docker preview")
    manager = DockerSandboxManager(storage)
    sandbox = await manager.start(run["id"], workspace)
    try:
        assert sandbox["status"] == "running", sandbox["error"]
        app = manager._client.containers.get(sandbox["container_id"])
        networks = app.attrs["NetworkSettings"]["Networks"]
        assert len(networks) == 1
        assert manager._client.networks.get(next(iter(networks))).attrs["Internal"]
        assert await manager.wait_for_ready(sandbox["id"], timeout=120), await manager.get_logs(sandbox["id"])
    finally:
        await manager.stop(sandbox["id"])
    names = [c.name for c in manager._client.containers.list(all=True)]
    assert all(sandbox["id"] not in name for name in names)
    assert not manager._client.networks.list(names=[f"paperforge-{sandbox['id']}"])


@pytest.mark.asyncio
async def test_sandbox_start_records_docker_downtime(storage, monkeypatch):
    from api.routes.sandboxes import SandboxStart, start_sandbox

    monkeypatch.setattr("paperforge.sandbox.docker_runner.docker_available", lambda: False)
    workspace = storage.apps_dir / "offline-app"
    workspace.mkdir()
    run = storage.create_run("offline", "Offline preview")
    artifact = storage.save_artifact(run["id"], "nextjs_app", {}, {"app_path": str(workspace)})
    sandbox = await start_sandbox(SandboxStart(app_artifact_id=artifact), DockerSandboxManager(storage))
    saved = storage.get_sandbox(sandbox["id"])
    assert saved["run_id"] == run["id"]
    assert saved["preview_status"] == sandbox["preview_status"] == "degraded"
