"""Docker sandbox manager.

Starts a Docker container per generated app, with:
- configured Node.js image
- mounted app directory
- dynamic port allocation
- memory and CPU limits
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import suppress
from threading import Lock
import time
import uuid
from pathlib import Path
from typing import Any

try:
    import docker
    from docker.errors import DockerException, NotFound
except ImportError:
    docker = None  # type: ignore

from paperforge.config import get_config
from paperforge.storage.db import Storage

logger = logging.getLogger(__name__)


def docker_available() -> bool:
    """Check if Docker is available and running."""
    if docker is None:
        return False
    try:
        client = docker.from_env()
        try:
            client.ping()
            return True
        finally:
            client.close()
    except Exception:
        return False


class DockerSandboxManager:
    """Manages Docker-based sandboxes for generated Next.js apps."""

    _start_lock = Lock()

    def __init__(self, storage: Storage) -> None:
        self.storage = storage
        self._client = None
        if docker_available():
            try:
                self._client = docker.from_env()
            except Exception:
                self._client = None

    async def start(self, run_id: str, app_path: str | Path) -> dict[str, Any]:
        return await asyncio.to_thread(self._start_serialized, run_id, app_path)

    def _start_serialized(self, run_id: str, app_path: str | Path) -> dict[str, Any]:
        with self._start_lock:
            return self._start(run_id, app_path)

    def _start(self, run_id: str, app_path: str | Path) -> dict[str, Any]:
        app_path = Path(app_path).resolve()
        try:
            app_path.relative_to(self.storage.apps_dir.resolve())
        except (ValueError, RuntimeError) as exc:
            raise PermissionError("Sandbox app path is outside the server workspace") from exc
        if app_path == self.storage.apps_dir.resolve():
            raise PermissionError("Sandbox app path must name a generated app workspace")
        if not app_path.exists() or not app_path.is_dir():
            raise FileNotFoundError(f"App path not found: {app_path}")

        cfg = get_config()

        # Enforce MAX_SANDBOXES limit
        running = self.storage.list_sandboxes(status="running")
        if len(running) >= cfg.MAX_SANDBOXES:
            raise RuntimeError(
                f"Maximum number of sandboxes reached ({cfg.MAX_SANDBOXES}). "
                "Stop an existing sandbox before starting a new one."
            )

        sandbox_id = f"sandbox_{uuid.uuid4().hex[:8]}"
        self.storage.save_sandbox(sandbox_id, run_id, str(app_path), preview_status="starting")
        name = f"paperforge-{sandbox_id}"
        limits = {
            "image": cfg.SANDBOX_IMAGE,
            "user": cfg.SANDBOX_RUN_AS_USER,
            "read_only": True,
            "security_opt": ["no-new-privileges"],
            "cap_drop": ["ALL"],
            "detach": True,
        }
        # Have the daemon allocate and reserve the host port in one operation.
        ports = {"3000/tcp": ("127.0.0.1", None)}
        try:
            if self._client is None:
                raise RuntimeError("Docker is not available")
            private = None
            if not cfg.PREVIEW_ALLOW_NETWORK:
                private = self._client.networks.create(name, driver="bridge", internal=True)
            app = self._client.containers.run(
                name=name, command=["npm", "run", "dev", "--", "--port", "3000", "--hostname", "0.0.0.0"],
                volumes={str(app_path): {"bind": "/app", "mode": "rw"}}, working_dir="/app",
                network=private.name if private else "bridge", ports=None if private else ports,
                environment={"NODE_ENV": "development", "WATCHPACK_POLLING": "true",
                             "HOME": "/tmp", "NEXT_TELEMETRY_DISABLED": "1"},
                tmpfs={"/tmp": "size=64m"}, mem_limit=cfg.SANDBOX_MEM_LIMIT,
                cpu_quota=cfg.SANDBOX_CPU_QUOTA, pids_limit=cfg.SANDBOX_PIDS_LIMIT, **limits,
            )
            endpoint = app
            if private:
                # Docker does not publish ports on internal-only networks. The relay
                # has no workspace mount and forwards only to this app's fixed port.
                script = Path(__file__).with_name("preview_relay.cjs").read_text(encoding="utf-8")
                endpoint = self._client.containers.run(
                    name=f"{name}-relay", command=["node", "-e", script, name],
                    network="bridge", ports=ports, mem_limit="64m", pids_limit=32,
                    cpu_quota=25000, **limits,
                )
                private.connect(endpoint)
            endpoint.reload()
            port = int(endpoint.ports["3000/tcp"][0]["HostPort"])
            self.storage.update_sandbox(
                sandbox_id, container_id=app.id, status="running", preview_port=port,
                preview_url=f"{cfg.PREVIEW_ORIGIN.rstrip('/')}:{port}",
                started_at=time.strftime("%Y-%m-%dT%H:%M:%S"),
            )
        except Exception as exc:
            logger.warning("Failed to start sandbox %s: %s", sandbox_id, exc)
            if self._client is not None:
                try:
                    self._remove_resources(sandbox_id)
                except DockerException:
                    logger.exception("Failed to clean up sandbox %s", sandbox_id)
            self.storage.update_sandbox(sandbox_id, status="error", preview_status="degraded", error=str(exc))
        return self.storage.get_sandbox(sandbox_id)

    def _remove_resources(self, sandbox_id: str, container_id: str | None = None) -> None:
        name = f"paperforge-{sandbox_id}"
        for identifier in (f"{name}-relay", container_id or name):
            with suppress(NotFound):
                self._client.containers.get(identifier).remove(force=True)
        with suppress(NotFound):
            self._client.networks.get(name).remove()

    async def stop(self, sandbox_id: str) -> dict[str, Any]:
        """Remove the sandbox, its relay and its private network."""
        sandbox = self.storage.get_sandbox(sandbox_id)
        if not sandbox:
            raise ValueError(f"Sandbox not found: {sandbox_id}")
        if self._client is not None:
            await asyncio.to_thread(self._remove_resources, sandbox_id, sandbox.get("container_id"))
        elif sandbox.get("container_id") and sandbox["status"] != "stopped":
            raise RuntimeError("Docker is unavailable; cannot stop the running sandbox")
        self.storage.update_sandbox(
            sandbox_id, status="stopped", preview_status="stopped", preview_url=None,
            stopped_at=time.strftime("%Y-%m-%dT%H:%M:%S"),
        )
        return {"sandbox_id": sandbox_id, "status": "stopped"}

    async def restart(self, sandbox_id: str) -> dict[str, Any]:
        """Restart a sandbox."""
        sandbox = self.storage.get_sandbox(sandbox_id)
        if not sandbox:
            raise ValueError(f"Sandbox not found: {sandbox_id}")

        await self.stop(sandbox_id)
        new_sandbox = await self.start(
            run_id=sandbox["run_id"],
            app_path=sandbox["app_path"],
        )
        return new_sandbox

    async def get_logs(self, sandbox_id: str, tail: int = 100) -> str:
        """Get container logs."""
        sandbox = self.storage.get_sandbox(sandbox_id)
        if not sandbox or not sandbox.get("container_id"):
            return ""

        if not self._client:
            return "[Docker not available]"

        try:
            container = self._client.containers.get(sandbox["container_id"])
            return container.logs(tail=tail).decode("utf-8", errors="replace")
        except Exception as e:
            return f"[Error getting logs: {e}]"

    async def health_check(self, sandbox_id: str) -> bool:
        """Check if the Next.js dev server is responding with HTTP 200."""
        sandbox = self.storage.get_sandbox(sandbox_id)
        if not sandbox or sandbox.get("status") != "running":
            return False

        port = sandbox.get("preview_port")
        if not port:
            return False

        try:
            import httpx
        except ImportError:
            # Fallback to TCP check if httpx not available
            try:
                reader, writer = await asyncio.open_connection("localhost", port)
                writer.close()
                await writer.wait_closed()
                return True
            except (ConnectionError, OSError):
                return False

        try:
            async with httpx.AsyncClient(trust_env=False) as client:
                resp = await client.get(f"http://127.0.0.1:{port}/", timeout=5.0)
                return resp.status_code == 200
        except Exception:
            return False

    async def wait_for_ready(self, sandbox_id: str, timeout: int = 60) -> bool:
        """Wait for sandbox to be ready, polling health check."""
        start = time.time()
        while time.time() - start < timeout:
            if await self.health_check(sandbox_id):
                return True
            await asyncio.sleep(1)
        return False

    async def list_sandboxes(self, status: str | None = None) -> list[dict[str, Any]]:
        return self.storage.list_sandboxes(status=status)

    async def shutdown_all(self) -> None:
        """Stop all running sandboxes. Called on app shutdown."""
        if not self._client:
            return

        running = self.storage.list_sandboxes(status="running")
        for sb in running:
            try:
                await self.stop(sb["id"])
            except Exception as e:
                logger.error(f"Error shutting down sandbox {sb['id']}: {e}")
