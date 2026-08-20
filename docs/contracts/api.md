# API

The FastAPI surface, grouped by resource prefix.

| prefix | purpose |
|---|---|
| `/api/runs` | create/list/get/patch/archive/restore/delete/cancel runs, messages, run state, events (SSE), papers |
| `/api/runs/{run_id}/tasks` | task queue + phase/status |
| `/api/library` | paper upload/list/get/pdf/cards |
| `/api/sandboxes` | sandbox lifecycle (start/stop/restart) |
| `/api/preview` | preview status + streaming proxy (`/api/preview/{sandbox_id}/`) |
| `/api/files` | sandbox file tree/read/write/create/rename/delete |
| `/api/apps` | workspace file tree/edit + revisions/download |
| `/api/artifacts` | artifact list/get/rename/delete/download |
| `/api/approvals` | list + resolve approvals |
| `/api/settings` | runtime settings |
| `/api/health` | liveness |

The OpenAPI schema at `/openapi.json` is the source of truth for machine
consumption; `npm run api:types` regenerates the TS bindings from it
(`web/lib/api/schema.d.ts`).

SSE lives at `/api/runs/{run_id}/events?after_seq=<cursor>` — see
[run events](run-events.md).

## Session list (PR-5A)

`GET /api/runs` lists runs with server-side filtering and keyset pagination:

```
GET /api/runs?q=&status=&paper_id=&archived=&cursor=&limit=
```

| param | type | meaning |
|---|---|---|
| `q` | string | substring match on title/id; literal `%`/`_`/`\` are escaped, not wildcards |
| `status` | string | one of `working` / `waiting_for_you` / `failed` / `preview_ready`; invalid → 400 |
| `paper_id` | string | reverse-filter via `run_papers` join |
| `archived` | bool | `true` lists archived, default lists active |
| `cursor` | string | base64url JSON `[pinned_bool, activity, created_at, id]`, no padding; invalid → 400 |
| `limit` | int | 1–200, default 50 |

Response:

```json
{ "items": [ { "id": "...", "title": "...", "product_status": "working", "pinned": false, "last_message_at": "...", "created_at": "...", "archived_at": null, "...": "..." } ], "next_cursor": "...", "has_more": false }
```

Stable sort: `pinned DESC, COALESCE(last_message_at, created_at) DESC,
created_at DESC, id DESC`. `product_status` is projected from raw internal
run/task state; raw statuses (active/init/running/waiting_user/error) are
never surfaced. `next_cursor` is present only when `has_more` is true.
