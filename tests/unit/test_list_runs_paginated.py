"""Tests for keyset-paginated session listing + product_status projection."""

from __future__ import annotations

from paperforge.storage.db import Storage


def _mk(storage: Storage, rid: str, status: str = "active"):
    return storage.create_run(rid, f"Run {rid}", status=status)


def test_product_status_working_for_running(storage: Storage):
    storage.create_run("r1", "R1", status="running")
    storage.create_run("r2", "R2", status="active")
    rows = storage.list_runs_paginated()
    by_id = {r["id"]: r for r in rows}
    assert by_id["r1"]["product_status"] == "working"
    assert by_id["r2"]["product_status"] is None


def test_product_status_failed_for_error(storage: Storage):
    storage.create_run("r1", "R1", status="error")
    rows = storage.list_runs_paginated()
    assert rows[0]["product_status"] == "failed"


def test_product_status_waiting_for_you(storage: Storage):
    storage.create_run("r1", "R1", status="waiting_user")
    rows = storage.list_runs_paginated()
    assert rows[0]["product_status"] == "waiting_for_you"


def test_product_status_preview_ready_for_completed(storage: Storage):
    storage.create_run("r1", "R1", status="completed")
    rows = storage.list_runs_paginated()
    assert rows[0]["product_status"] == "preview_ready"


def test_status_filter_selects_only_matching(storage: Storage):
    storage.create_run("r_work", "W", status="running")
    storage.create_run("r_fail", "F", status="error")
    rows = storage.list_runs_paginated(status="working")
    assert [r["id"] for r in rows] == ["r_work"]
    rows = storage.list_runs_paginated(status="failed")
    assert [r["id"] for r in rows] == ["r_fail"]


def test_archived_filter(storage: Storage):
    storage.create_run("r_act", "A")
    storage.create_run("r_arch", "B")
    storage.archive_run("r_arch")
    active = storage.list_runs_paginated()
    assert [r["id"] for r in active] == ["r_act"]
    archived = storage.list_runs_paginated(archived=True)
    assert [r["id"] for r in archived] == ["r_arch"]


def test_pinned_sort_first(storage: Storage):
    storage.create_run("r_a", "A")
    storage.create_run("r_b", "B")
    storage.create_run("r_c", "C")
    storage.update_run("r_c", pinned=True)
    rows = storage.list_runs_paginated()
    assert rows[0]["id"] == "r_c"


def test_literal_like_escape(storage: Storage):
    storage.create_run("r_pct", "100% complete")
    storage.create_run("r_other", "Other")
    rows = storage.list_runs_paginated(query="100%")
    assert [r["id"] for r in rows] == ["r_pct"]


def test_cursor_pagination_no_overlap(storage: Storage):
    for i in range(5):
        storage.create_run(f"r_{i}", f"Run {i}")
    page1 = storage.list_runs_paginated(limit=2)
    assert len(page1) == 2
    cursor = (
        bool(page1[-1]["pinned"]),
        page1[-1]["last_message_at"] or page1[-1]["created_at"],
        page1[-1]["created_at"],
        page1[-1]["id"],
    )
    page2 = storage.list_runs_paginated(limit=2, cursor=cursor)
    ids1 = {r["id"] for r in page1}
    ids2 = {r["id"] for r in page2}
    assert not (ids1 & ids2)


def test_paper_id_filter(storage: Storage):
    storage.create_run("r1", "R1")
    storage.create_run("r2", "R2")
    storage.upsert_paper("p1", "Paper", "/tmp/p.pdf", status="uploaded")
    storage.attach_paper_to_run("r1", "p1")
    rows = storage.list_runs_paginated(paper_id="p1")
    assert [r["id"] for r in rows] == ["r1"]
