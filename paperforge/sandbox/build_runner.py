"""Run generated project commands in short-lived Docker containers."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

from paperforge.config import get_config
from paperforge.observability.metrics import get_metrics

logger = logging.getLogger(__name__)


@dataclass
class BuildResult:
    """Outcome of a BuildRunner.run() call."""

    ok: bool = False
    exit_code: int | None = None
    stdout: str = ""
    stderr: str = ""
    environment: str = "docker"
    degraded: bool = False
    fallback_reason: str | None = None
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    install_succeeded: bool = False
    build_succeeded: bool = False


class BuildRunner:
    async def command(
        self, root: Path, argv: list[str], timeout: int, *, network: bool = False,
        on_line: Callable[[str], Awaitable[None]] | None = None,
    ) -> BuildResult:
        try:
            import docker
            from docker.errors import DockerException
            from docker.types import LogConfig
        except ImportError:
            return BuildResult(degraded=True, fallback_reason="docker_sdk_unavailable", errors=["Docker SDK unavailable"])
        cfg = get_config()
        result = BuildResult()
        client = None
        container = None
        log_task = None
        try:
            client = await asyncio.to_thread(docker.from_env)
            container = await asyncio.to_thread(
                client.containers.create,
                image=cfg.SANDBOX_IMAGE,
                command=argv,
                volumes={str(root.resolve()): {"bind": "/app", "mode": "rw"}},
                working_dir="/app",
                environment={"HOME": "/tmp", "NEXT_TELEMETRY_DISABLED": "1"},
                user=cfg.SANDBOX_RUN_AS_USER,
                network_disabled=not network,
                mem_limit=cfg.SANDBOX_MEM_LIMIT,
                cpu_quota=cfg.SANDBOX_CPU_QUOTA,
                pids_limit=cfg.SANDBOX_PIDS_LIMIT,
                security_opt=["no-new-privileges"],
                cap_drop=["ALL"],
                log_config=LogConfig(type="json-file", config={"max-size": "2m", "max-file": "1"}),
                detach=True,
            )
            await asyncio.to_thread(container.start)
            if on_line is not None:
                async def relay_logs():
                    stream = await asyncio.to_thread(container.logs, stream=True, follow=True)
                    chunks = iter(stream)
                    try:
                        while (chunk := await asyncio.to_thread(next, chunks, None)) is not None:
                            for line in chunk.decode("utf-8", errors="replace").splitlines():
                                await on_line(line)
                    finally:
                        stream.close()

                log_task = asyncio.create_task(relay_logs())
            deadline = time.monotonic() + timeout
            while True:
                await asyncio.to_thread(container.reload)
                if container.status != "running":
                    break
                if time.monotonic() >= deadline:
                    result.errors.append(f"Command timed out after {timeout}s")
                    return result
                await asyncio.sleep(0.5)
            if log_task is not None:
                await log_task
            logs = await asyncio.to_thread(container.logs, tail=1000)
            result.stdout = logs.decode("utf-8", errors="replace")[-100_000:]
            result.exit_code = container.attrs["State"]["ExitCode"]
            result.ok = result.exit_code == 0
            if not result.ok:
                result.errors.append(result.stdout.strip() or f"Command exited with status {result.exit_code}")
        except DockerException as exc:
            result.degraded = True
            result.fallback_reason = "docker_unavailable"
            result.errors.append(f"Docker execution unavailable: {exc}")
        finally:
            if container is not None:
                try:
                    await asyncio.to_thread(container.remove, force=True)
                except DockerException:
                    logger.warning("Failed to remove build container", exc_info=True)
            if log_task is not None:
                await asyncio.gather(log_task, return_exceptions=True)
            if client is not None:
                await asyncio.to_thread(client.close)
        return result

    async def run(self, app_path: Path, install_timeout: int = 300, build_timeout: int = 300) -> BuildResult:
        if not (app_path / "package.json").is_file():
            return BuildResult(errors=["package.json not found"])
        started = time.monotonic()
        install = "ci" if (app_path / "package-lock.json").is_file() else "install"
        result = await self.command(app_path, ["npm", install, "--no-audit", "--no-fund"], install_timeout, network=True)
        if result.ok:
            result = await self.command(app_path, ["npm", "run", "build"], build_timeout)
            result.install_succeeded = True
            result.build_succeeded = result.ok
        metrics = get_metrics()
        metrics.increment("build_total")
        metrics.record_duration("build_duration_ms", (time.monotonic() - started) * 1000)
        return result
