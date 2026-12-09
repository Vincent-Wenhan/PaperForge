"""FastAPI application entrypoint."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

from paperforge.config import get_config
from paperforge.orchestrator.events import get_event_manager
from paperforge.sandbox.docker_runner import DockerSandboxManager, docker_available
from paperforge.sandbox.monitor import start_monitor, stop_monitor
from paperforge.storage.db import SnapshotUnavailable, get_storage, init_db


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize the database, orchestrator, and sandbox monitor on startup."""
    cfg = get_config()
    init_db()
    app.state.config = cfg
    storage = get_storage()
    app.state.storage = storage
    app.state.event_manager = get_event_manager()

    # Requeue tasks whose leases expired while the process was down, so the
    # UI doesn't stay stuck on "running" with no worker. This is pre-
    # subscription startup reconciliation: it emits no task.updated events;
    # a connected client gets the recovered queued state via /state.
    storage.recover_stale_running_tasks()

    # Restart recovery: re-enqueue any tasks that were still queued when the
    # process shut down. The queue stores only task ids (never coroutines), so
    # queued work is restored purely from the DB.
    from api.routes.messages import _run_queue

    for queued in storage.list_queued_tasks():
        await _run_queue.enqueue(queued["run_id"], queued["id"])

    # Shared preview proxy client: one keepalive pool across
    # all sandbox requests instead of a fresh AsyncClient per request.
    import httpx
    app.state.preview_http = httpx.AsyncClient(
        timeout=httpx.Timeout(30),
        follow_redirects=False,
        limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
    )

    # Start sandbox monitor
    if docker_available():
        manager = DockerSandboxManager(storage=app.state.storage)
        app.state.sandbox_manager = manager
        await start_monitor(manager)
        app.state.monitor = True
    else:
        app.state.sandbox_manager = None
        app.state.monitor = False

    yield

    # Cleanup
    await app.state.preview_http.aclose()
    await stop_monitor()
    if hasattr(app.state, "sandbox_manager") and app.state.sandbox_manager:
        await app.state.sandbox_manager.shutdown_all()


def create_app() -> FastAPI:
    """Application factory."""
    logging.basicConfig(level=logging.INFO)

    cfg = get_config()
    app = FastAPI(
        title="PaperForge API",
        version="0.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(SnapshotUnavailable)
    async def unavailable_revision(request, exc):
        return JSONResponse(status_code=503, content={"detail": str(exc)})

    @app.middleware("http")
    async def require_trusted_browser_origin(request, call_next):
        origin = request.headers.get("origin")
        if request.method not in {"GET", "HEAD", "OPTIONS"} and origin and origin not in cfg.CORS_ORIGINS:
            return JSONResponse(status_code=403, content={"detail": "Untrusted browser origin"})
        return await call_next(request)

    # Register routers
    from api.routes import (
        runs,
        messages,
        events,
        library,
        sandboxes,
        preview,
        files,
        settings,
        approvals,
        artifacts,
        apps,
        tasks,
    )

    app.include_router(runs.router, prefix="/api/runs", tags=["runs"])
    app.include_router(messages.router, prefix="/api/runs", tags=["messages"])
    app.include_router(events.router, prefix="/api/runs", tags=["events"])
    app.include_router(library.router, prefix="/api/library", tags=["library"])
    app.include_router(sandboxes.router, prefix="/api/sandboxes", tags=["sandboxes"])
    app.include_router(preview.router, prefix="/api/preview", tags=["preview"])
    app.include_router(files.router, prefix="/api/files", tags=["files"])
    app.include_router(settings.router, prefix="/api/settings", tags=["settings"])
    app.include_router(approvals.router, prefix="/api/approvals", tags=["approvals"])
    app.include_router(artifacts.router, prefix="/api/artifacts", tags=["artifacts"])
    app.include_router(apps.router, prefix="/api/apps", tags=["apps"])
    app.include_router(tasks.router, prefix="/api/runs/{run_id}/tasks", tags=["tasks"])

    @app.get("/api/health")
    async def health():
        return {"status": "ok", "version": "0.1.0"}

    @app.get("/api/metrics")
    async def metrics():
        from paperforge.observability.metrics import get_metrics

        return get_metrics().snapshot()

    return app


app = create_app()
