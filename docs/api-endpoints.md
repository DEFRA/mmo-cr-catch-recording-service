# Catch Recording Service — API Endpoint Reference

> A complete, single-page inventory of every HTTP endpoint currently exposed by this service. For full
> request/response contracts and business rules see the linked per-capability documentation; this
> document is the quick-reference index, not a duplicate of those contracts. A machine-readable
> OpenAPI 3.1 contract for every endpoint below also exists at
> [`src/openapi/openapi.yaml`](../src/openapi/openapi.yaml), and is served live, unauthenticated, at
> `GET /openapi.json` and `GET /openapi.yaml`.

## Conventions used below

- **Auth** — `Entra + <capability>` means the route requires a valid Microsoft Entra External ID
  access token and that the caller holds the named capability through their User Profile Service roles (see
  [`docs/entra-authentication.md`](./entra-authentication.md)); fixed static tokens are no longer accepted.
  `none` means the route is unauthenticated.
- **`{param}`** — a path parameter.
- All Catch Recording business endpoints are versioned under `/v1`.
- Every endpoint validates its transport shape with Joi and returns the safe, central error shape
  described in [`docs/error-handling.md`](./error-handling.md) — no raw internal error, stack trace, or
  dependency response is ever returned.

---

## Platform

| Method | Path      | Auth | Description                                                                         |
| :----- | :-------- | :--- | :---------------------------------------------------------------------------------- |
| GET    | `/health` | none | Fast, dependency-free liveness/readiness probe. Returns `{ "message": "success" }`. |

## Generic service skeleton (example — not Catch Recording domain)

| Method | Path                   | Auth | Description                                            |
| :----- | :--------------------- | :--- | :----------------------------------------------------- |
| GET    | `/example`             | none | Lists example data from the generic skeleton template. |
| GET    | `/example/{exampleId}` | none | Retrieves one example record by id, or `404`.          |

## OpenAPI contract (documentation-delivery only — not a Catch Recording business endpoint)

| Method | Path            | Auth | Description                                                        |
| :----- | :-------------- | :--- | :----------------------------------------------------------------- |
| GET    | `/openapi.json` | none | The committed `src/openapi/openapi.yaml` contract, served as JSON. |
| GET    | `/openapi.yaml` | none | The committed `src/openapi/openapi.yaml` contract, served as-is.   |

---

## Catch Records

Source: `src/routes/catch-records.js`. See
[`docs/canonical-catch-record.md`](./canonical-catch-record.md),
[`docs/catch-recording-lifecycle.md`](./catch-recording-lifecycle.md) and the other
`docs/catch-recording-*.md` files for full contracts.

### Commands (create, mutate, lifecycle transitions)

| Method | Path                                           | Auth                          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :----- | :--------------------------------------------- | :---------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/v1/catch-records`                            | Entra + `catch-record.create` | Creates the first persistent `DRAFT` Catch Record for a vessel. Optional `catchRecordReference` to supply a client-chosen friendly reference (validated for format and uniqueness; auto-generated when omitted — see below). Optional `Idempotency-Key` header. Returns `201`.                                                                                                                                                                                                                                                                                                                         |
| PUT    | `/v1/catch-records/{catchRecordId}`            | Entra + `catch-record.update` | Complete mobile replacement of client-owned content. Requires `If-Match` (expected version). Max payload 1 MB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| PATCH  | `/v1/catch-records/{catchRecordId}`            | Entra + `catch-record.update` | Generic section save — one of `trip`, `pairFishing`, `gears`, `speciesNotLanded`. Requires `If-Match`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| DELETE | `/v1/catch-records/{catchRecordId}`            | Entra + `catch-record.update` | Abandons an eligible, never-submitted `DRAFT`. Requires `If-Match`. Returns `204`, idempotent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST   | `/v1/catch-records/{catchRecordId}/submission` | Entra + `catch-record.submit` | Submits the Catch Record — generates the immutable JSON snapshot and PDF receipt. Requires `If-Match`; optional `Idempotency-Key`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST   | `/v1/catch-records/{catchRecordId}/edit-start` | Entra + `catch-record.amend`  | Starts an in-place amendment (`SUBMITTED`/`COMPLETE` → `DRAFT`). Requires `If-Match` and a JSON body with a required `amendmentReason` (1–500 characters of plain text, no control characters), stored at the record root; optional `Idempotency-Key`. Amendment saves reuse the `PATCH` route above; resubmission reuses the `POST .../submission` route above. Staff holding `catch-record.admin.amend` may call this route, `PUT`, `PATCH` and `POST .../submission` on a record submitted at least once (otherwise `403 ADMIN_ACTION_NOT_PERMITTED`); `POST` create and `DELETE` stay fisher-only. |

### Queries

| Method | Path                                                                              | Auth                        | Description                                                                                                                                                                                                                                           |
| :----- | :-------------------------------------------------------------------------------- | :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/catch-records`                                                               | Entra + `catch-record.read` | Owner-scoped, bounded listing. Query: `limit` (default 20, max 100), optional `status` filter.                                                                                                                                                        |
| GET    | `/v1/catch-records/{catchRecordId}`                                               | Entra + `catch-record.read` | Complete retrieval with derived display status and domain-progress facts.                                                                                                                                                                             |
| GET    | `/v1/catch-records/{catchRecordId}/history`                                       | Entra + `catch-record.read` | Combined lifecycle/audit history, bounded and deterministically ordered. Query: `limit` (default 20, max 100) or `page`/`pageSize` (default 20, max 100; adds `pagination`); the two forms are mutually exclusive. Staff actions show as `MMO staff`. |
| GET    | `/v1/catch-records/{catchRecordId}/submissions`                                   | Entra + `catch-record.read` | Lists every submission version's artifact metadata (no artifact body).                                                                                                                                                                                |
| GET    | `/v1/catch-records/{catchRecordId}/submissions/{submissionNumber}/{artifactType}` | Entra + `catch-record.read` | Retrieves one immutable artifact body. `artifactType` is `json` or `pdf`. Returns the file as an attachment download.                                                                                                                                 |

---

## Vessel Favourites and Skippers

Source: `src/routes/vessel-profiles.js`. Full contract:
[`docs/catch-recording-vessel-profiles.md`](./catch-recording-vessel-profiles.md).

### Favourite gears

| Method | Path                                              | Auth                          | Description                                                                                                                                      |
| :----- | :------------------------------------------------ | :---------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/vessels/{vesselId}/favourite-gears`          | Entra + `catch-record.read`   | Returns `{ vesselId, favouriteGearIds }` (empty array if none yet).                                                                              |
| POST   | `/v1/vessels/{vesselId}/favourite-gears`          | Entra + `catch-record.update` | Payload `{ gearId }`. Validates against the Reference Data Service. Idempotent; optional `Idempotency-Key`. Returns `200` with the updated list. |
| DELETE | `/v1/vessels/{vesselId}/favourite-gears/{gearId}` | Entra + `catch-record.update` | Removes the favourite. Safe to repeat. Returns `204`.                                                                                            |

### Favourite species

| Method | Path                                                   | Auth                          | Description                                                                        |
| :----- | :----------------------------------------------------- | :---------------------------- | :--------------------------------------------------------------------------------- |
| GET    | `/v1/vessels/{vesselId}/favourite-species`             | Entra + `catch-record.read`   | Returns `{ vesselId, favouriteSpeciesIds }`.                                       |
| POST   | `/v1/vessels/{vesselId}/favourite-species`             | Entra + `catch-record.update` | Payload `{ speciesId }`. Same validation/idempotency behaviour as favourite gears. |
| DELETE | `/v1/vessels/{vesselId}/favourite-species/{speciesId}` | Entra + `catch-record.update` | Removes the favourite. Safe to repeat. Returns `204`.                              |

### Favourite ports

| Method | Path                                              | Auth                          | Description                                                                     |
| :----- | :------------------------------------------------ | :---------------------------- | :------------------------------------------------------------------------------ |
| GET    | `/v1/vessels/{vesselId}/favourite-ports`          | Entra + `catch-record.read`   | Returns `{ vesselId, favouritePortIds }`.                                       |
| POST   | `/v1/vessels/{vesselId}/favourite-ports`          | Entra + `catch-record.update` | Payload `{ portId }`. Same validation/idempotency behaviour as favourite gears. |
| DELETE | `/v1/vessels/{vesselId}/favourite-ports/{portId}` | Entra + `catch-record.update` | Removes the favourite. Safe to repeat. Returns `204`.                           |

### Vessel-owned skippers

| Method | Path                                          | Auth                          | Description                                                                                                                                                                                  |
| :----- | :-------------------------------------------- | :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/vessels/{vesselId}/skippers`             | Entra + `catch-record.read`   | Returns `{ vesselId, skippers: [{ id, name, phoneNumber, email }] }`.                                                                                                                        |
| POST   | `/v1/vessels/{vesselId}/skippers`             | Entra + `catch-record.update` | Payload `{ name, phoneNumber?, email? }`. Server-generates `id`. Idempotent for a case-insensitive, trimmed duplicate name; optional `Idempotency-Key`. Returns `200` with the updated list. |
| DELETE | `/v1/vessels/{vesselId}/skippers/{skipperId}` | Entra + `catch-record.update` | Removes the skipper. Safe to repeat. Returns `204`. No update endpoint exists (deferred — no confirmed UI requirement).                                                                      |

---

## Admin (staff) APIs

Source: `src/routes/admin-catch-records.js`. Registered only when `ADMIN_ROUTES_ENABLED` is `true` (default
`false`). They require a staff Entra token (the `ENTRA_STAFF_*` tenant) whose roles grant the capability; a
fisher token is refused even if it somehow carried the capability. They are cross-owner, read-only and only
ever return records submitted at least once. Responses carry `Cache-Control: no-store`.

| Method | Path                                                                      | Auth                                                                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| :----- | :------------------------------------------------------------------------ | :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/catch-records`                                                 | Entra + `catch-record.admin.read`                                           | Search. Query: `s`, `vessel`, `createdBy`, `adminPort` (case/punctuation-insensitive contains, max 64, at least 3 characters unless another filter is present, otherwise `400 SEARCH_TERM_TOO_SHORT`), `tripEndFrom`, `tripEndTo` (`YYYY-MM-DD`, else `400 INVALID_DATE`), `vesselId`, `createdByUserId`, repeatable `status` (`received`, `amended`, `late`) and `channel`, `page` (default 1), `pageSize` (default 10, max 100), `sort` (`tripEndDate` default, `reference`, `vesselName`, `createdAt`; `-` prefix reverses). Returns `{ items, page, pageSize, totalItems, totalPages }`.                                                                                                                         |
| GET    | `/v1/admin/catch-records/{reference}`                                     | Entra + `catch-record.admin.read`                                           | One submission, from its immutable stored snapshot (`submission` query, default latest; `1` is the original record). Unknown reference, never-submitted draft or unknown submission is `404 CATCH_RECORD_NOT_FOUND`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/v1/admin/catch-records/{reference}/submissions`                         | Entra + `catch-record.admin.read`                                           | Every submission version, newest first: `number`, `label`, `isCurrent`, `isOriginal`, `submittedAt`, `receivedAt`, `submittedBy`, `channel`, `amendment`, `amendmentReason` and `artifacts { json, pdf }` availability. Responses are `no-store`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET    | `/v1/admin/catch-records/{reference}/submissions/{submissionNumber}/pdf`  | Entra + `catch-record.admin.export`                                         | Streams the stored PDF receipt as an attachment; never regenerated. Missing artifact is `404 ARTIFACT_NOT_AVAILABLE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET    | `/v1/admin/catch-records/{reference}/submissions/{submissionNumber}/json` | Entra + `catch-record.admin.export`                                         | Streams the stored JSON snapshot as an attachment. Missing artifact is `404 ARTIFACT_NOT_AVAILABLE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/v1/admin/catch-records/{reference}/history`                             | Entra + `catch-record.admin.read-history`                                   | Trip timeline, newest first. Query: `page` (default 1), `pageSize` (default 5, max 100). Returns `{ items, page, pageSize, totalItems, totalPages }`; each item is `{ occurredAt, action { code, text }, actor, details }`. Draft-editing events are excluded.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET    | `/v1/admin/catch-records/{reference}/notes`                               | Entra + `catch-record.admin.read`                                           | Staff notes, newest first. Query: `page` (default 1), `pageSize` (default 50, max 100). Returns `{ items, page, pageSize, totalItems, totalPages }`; each note is `{ id, sequence, text, createdAt, author { id, displayName, role } }`. Never visible to fisher endpoints.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| POST   | `/v1/admin/catch-records/{reference}/notes`                               | Entra + `catch-record.admin.note`                                           | Adds an immutable note (no edit or delete). Body `{ "text" }`: trimmed, 1-2,000 characters, plain text; invalid text is 422 with `details[0] { path: "text", code, message }`. Optional `Idempotency-Key` replays the original note. Appends a `NOTE_ADDED` history event. Returns 201.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GET    | `/v1/admin/catch-entries`                                                 | Entra + `catch-record.admin.read-breakdown`                                 | Trip breakdown: one row per gear and catch of the latest submitted version. Query: `s`, `vessel`, `adminPort`, `species`, `gearType`, `port` (contains on name or code, max 64; `port` matches departure OR return; `vessel`/`s` under 3 characters need a trip end range, else `400 SEARCH_TERM_TOO_SHORT`), `tripEndFrom`, `tripEndTo` (`400 INVALID_DATE`), `weightMin`, `weightMax` (numbers >= 0), `page`, `pageSize` (default 10, max 100), `sort` (`-tripEndDate` default, `reference`, `vesselName`, `species`, `gearType`, `weightKg`; `-` reverses). A filter matching over 5,000 values is `400 FILTER_TOO_BROAD`. Returns `{ items, page, pageSize, totalItems, totalPages }`. Responses are `no-store`. |
| GET    | `/v1/admin/catch-records/export`                                          | Entra + `catch-record.admin.export`                                         | CSV export of the records the search filters match (paging ignored; `sort` honoured). Columns: `Trip ID`, `Trip start date`, `Trip end date`, `Vessel`, `PLN`, `RSS`, `Admin port`, `Created by`, `User role`, `Retained catch`, `Status`, `Submission method`, `Created on`. Streamed UTF-8 RFC 4180, `Content-Disposition: attachment; filename="catch-records-<yyyy-mm-dd>.csv"`. Text cells starting `=`, `+`, `-`, `@`, tab or CR are prefixed `'`. More than `EXPORT_MAX_ROWS` (default 50,000) matches is `422 EXPORT_TOO_LARGE` with `details[0].limit` and no count.                                                                                                                                        |
| GET    | `/v1/admin/catch-entries/export`                                          | Entra + `catch-record.admin.export` AND `catch-record.admin.read-breakdown` | CSV export of the Trip breakdown the entry filters match (paging ignored), with the 28 columns from `Trip end date` to `Trip notes` (notes oldest first, `d MMMM yyyy, HH:mm (author): text` joined by `\|`). Same streaming, injection protection and `EXPORT_TOO_LARGE` cap; filename `catch-entries-<yyyy-mm-dd>.csv`.                                                                                                                                                                                                                                                                                                                                                                                            |

---

## Endpoint count summary

```text
Platform:                     1  (GET /health)
Generic skeleton (example):   2
Catch Records commands:       7
Catch Records queries:        5
Vessel favourites:            9  (3 resource types x list/add/remove)
Vessel skippers:              3
Admin (staff, flag-gated):    11
-----------------------------------
Total:                        38

OpenAPI contract delivery (not counted above): 2  (GET /openapi.json, GET /openapi.yaml)
```
