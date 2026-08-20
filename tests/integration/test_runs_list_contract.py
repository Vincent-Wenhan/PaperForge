"""Contract tests for GET /api/runs returning a paginated object."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api.main import create_app


def _client():
    return TestClient(create_app())


def test_list_returns_object_shape():
    c = _client()
    c.post("/api/runs", json={"title": "A"})
    r = c.get("/api/runs")
    assert r.status_code == 200
    body = r.json()
    assert set(body.keys()) >= {"items", "has_more"}
    assert body["items"][0]["product_status"] is None


def test_invalid_status_400():
    c = _client()
    r = c.get("/api/runs", params={"status": "active"})
    assert r.status_code == 400


def test_invalid_cursor_400():
    c = _client()
    r = c.get("/api/runs", params={"cursor": "!!not-valid!!"})
    assert r.status_code == 400


def test_cursor_roundtrip():
    c = _client()
    for i in range(3):
        c.post("/api/runs", json={"title": f"Run {i}"})
    r1 = c.get("/api/runs", params={"limit": 2})
    assert r1.status_code == 200
    b1 = r1.json()
    assert b1["has_more"] is True
    assert len(b1["items"]) == 2
    assert b1["next_cursor"]

    r2 = c.get("/api/runs", params={"limit": 2, "cursor": b1["next_cursor"]})
    b2 = r2.json()
    ids1 = {i["id"] for i in b1["items"]}
    ids2 = {i["id"] for i in b2["items"]}
    assert not (ids1 & ids2)


def test_search_filter():
    c = _client()
    c.post("/api/runs", json={"title": "Alpha Paper"})
    c.post("/api/runs", json={"title": "Beta"})
    r = c.get("/api/runs", params={"q": "Alpha"})
    items = r.json()["items"]
    assert len(items) == 1
    assert items[0]["title"] == "Alpha Paper"


def test_product_status_projected():
    c = _client()
    c.post("/api/runs", json={"title": "Working"})
    # Can't force raw status through the public API; verify the field is
    # always present and null/valid rather than leaking raw `active`.
    r = c.get("/api/runs")
    items = r.json()["items"]
    assert all("product_status" in i for i in items)
    assert all(i["product_status"] in (None, "working", "waiting_for_you", "failed", "preview_ready") for i in items)
