# Trackline API

Use your application's HTTPS address as the base URL. The local development base URL is `http://127.0.0.1:4173`. The API runs in the existing Amplify backend and connects to the same MySQL database.

## Create a key

Sign in, open **API access**, and create a named key. Choose **Read only** or **Read and write**, with an expiry of 1–365 days (default 90). Copy the key immediately; it is returned only once and only its SHA-256 hash is stored. Keys act as the user who created them and can access workspace items, including archived items by ID. Each user manages their own keys, with up to 20 active keys. Revoke a key from the same page. Changing or resetting the account password revokes its keys.

Send exactly one of these headers:

```http
Authorization: Bearer YOUR_KEY
```

```http
X-API-Key: YOUR_KEY
```

Use `Content-Type: application/json` for writes. Keys belong in request headers, never URLs or frontend source code. Key authentication is intended for server-to-server integrations; cross-origin browser requests are not enabled. Browser sign-in retains the existing same-origin protections. API keys cannot manage users, passwords, projects, or other keys.

The machine-readable [OpenAPI specification](public/openapi.json) is also served at `/openapi.json` for import into Postman or another API client.

## Endpoints

| Method | Path | Access | Result |
| --- | --- | --- | --- |
| GET | `/api/items` | Read | Item summaries and `nextCursor` |
| GET | `/api/items/{id}` | Read | Full item, events, attachment metadata, subtasks and dependencies |
| POST | `/api/items` | Write | Create an item or subtask |
| PATCH | `/api/items/{id}` | Write | Update selected fields using the current `version` |
| PATCH | `/api/items/{id}/status` | Write | Change status using the current `version` |
| POST | `/api/items/{id}/events` | Write | Add a comment or work log |
| GET | `/api/projects` | Read | Existing project names |
| GET | `/api/members` | Read | Display names to use as `owner` |
| GET | `/api/options` | Read | All valid types, statuses, priorities, projects, assignees and attachment rules |
| GET | `/api/images/{id}` | Read | Image bytes; `?part=0` returns a base64 chunk |

Write access includes read access. Item IDs are numeric, for example `123` for `TL-123`.

## Read and paginate

```http
GET /api/items?limit=100&project=Billing&status=In%20review
X-API-Key: YOUR_KEY
```

```json
{"items": [{"id": 123, "title": "Fix invoice", "version": 2}], "nextCursor": 123}
```

The example response is abbreviated. Fetch `/api/items/123` for full details. Lists use ascending ID order. Pass `after=123` with the same filters for the next page. Stop when `nextCursor` is `null`. `limit` is 1–200, default 100.

Available exact-match filters: `project`, `status`, `type`, `priority`, `owner` (display name; empty selects unassigned), and `parentId` (subtasks of that parent). `archived=exclude` is the default; use `include` for all items or `only` for the archive.

## Create an item

```http
POST /api/items
Authorization: Bearer YOUR_KEY
Content-Type: application/json

{
  "title": "Fix invoice totals",
  "project": "Billing",
  "type": "Bug",
  "assignedTo": "Member display name",
  "team": "",
  "status": "To do",
  "priority": "High",
  "dueDate": "2026-12-15",
  "description": "Totals differ from the source invoice.",
  "resolution": "",
  "attachments": []
}
```

Success returns HTTP 201 and the full saved item, including `id` and `version`. Title and an existing project are required. Defaults are Task, To do, Medium, and unassigned. Discover available names through `/api/projects` and `/api/members`.

The creation fields correspond to the frontend as follows:

| Frontend field | API property | Notes |
| --- | --- | --- |
| Title | `title` | Required, up to 180 characters |
| Project | `project` | Required; existing project name |
| Type | `type` | Feature, Bug, Fix, or Task |
| Assignee | `assignedTo` or `owner` | Member display name, or empty for unassigned; `AssignedTo` and `assignee` also accepted |
| Team | `team` | Optional label, up to 100 characters; not shown for subtasks |
| Status | `status` | To do, In progress, Blocked, In review, or Done |
| Priority | `priority` | Low, Medium, High, or Urgent |
| Due date | `dueDate` or `due` | YYYY-MM-DD, or empty |
| Description | `description` | Plain text, up to 10,000 characters; links stay clickable |
| Resolution | `resolution` | Required for In review and Done |
| Images in description | `attachments` or `images` | Uploaded image references or inline base64 images; see Attachments |

Use `GET /api/options` to discover the current choices for every dropdown, available assignee display names and usernames, and attachment limits. Types are **Feature, Bug, Fix, Task**; priorities are **Low, Medium, High, Urgent**; statuses are **To do, In progress, Blocked, In review, Done**. These three choice fields accept lowercase/mixed-case inputs and are returned in frontend capitalization. Responses use the stored names `owner`, `due`, and `images`. Unsupported input fields and conflicting aliases return HTTP 400 instead of being silently ignored. The attachment example below explains both upload styles.

For a subtask, add `parentId` and optionally `dependencyIds: [124, 125]`. It inherits its parent's project. Dependencies must refer to sibling subtasks and cannot form a cycle. Parent links cannot be changed with PATCH.

## Update an item

First read the current item. Send only fields you want to change, plus its version:

```http
PATCH /api/items/123
X-API-Key: YOUR_KEY
Content-Type: application/json

{
  "version": 2,
  "status": "In review",
  "resolution": "Corrected the rounding and verified invoice totals."
}
```

Success returns HTTP 200 with the new version. Supported fields are `title`, `project`, `type`, `owner`/`assignedTo`, `team`, `status`, `priority`, `due`/`dueDate`, `description`, `resolution`, and `dependencyIds`. On PATCH, `attachments` adds new images (alias for `newImages`); existing images stay attached unless explicitly removed. Send an empty string to clear an optional text field. Due dates use `YYYY-MM-DD` or an empty string. In review and Done require a nonblank resolution. Other status, project, dependency and archive rules are the same as the app. API edits appear in the existing activity history under the key owner's account.

HTTP 409 means another edit has changed the item. Fetch it again, merge changes, and explicitly retry using its latest version. Do not blindly retry writes after a timeout; check the saved item first.

## Comments and work logs

```http
POST /api/items/123/events
X-API-Key: YOUR_KEY
Content-Type: application/json

{"kind":"Comment","body":"Verified the fix against production samples."}
```

Use `"kind":"Work log"` with integer `minutes` from 1–1440 to record time. You can also include an `update` object with these fields in an item PATCH to save an edit and comment atomically.

## Attachments

For a small image, include it directly when creating an item:

```json
{
  "title": "Invoice screenshot",
  "project": "Billing",
  "attachments": [
    {"filename": "invoice.png", "mimeType": "image/png", "data": "BASE64_IMAGE_BYTES"}
  ]
}
```

For larger images use staged chunks:

Existing chunked upload endpoints also accept write keys. PUT a base64 chunk as `{"data":"..."}` to `/api/uploads/{uuid}/{part}` (parts start at 0, maximum 26; each chunk at most 524288 base64 characters). Then pass `images` on create or `newImages` on PATCH as `[{"uploadId":"uuid","parts":2,"filename":"image.png","mimeType":"image/png"}]`. Uploads expire after 24 hours. Use `removedImageIds` in a PATCH to remove an attachment, or DELETE `/api/items/{id}/images/{imageId}` with JSON body `{}`. Large-image reads can use `/api/images/{id}?part=N`, returning `{"data":"base64"}` with chunks of 524288 raw bytes.

## Errors

Errors are JSON, for example `{"error":"This API key is read-only."}`. Common status codes: 400 invalid input, 401 missing/invalid/revoked/expired key, 403 insufficient access or mandatory password change, 404 missing item, 409 stale version, 413 oversized request, and 415 missing JSON content type. Dates, completion/review timestamps, versions, archive eligibility and activity are managed by the backend.
