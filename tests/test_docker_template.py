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
        assert await manager.wait_for_ready(sandbox["id"], timeout=120), await manager.get_logs(sandbox["id"])
    finally:
        await manager.stop(sandbox["id"])
