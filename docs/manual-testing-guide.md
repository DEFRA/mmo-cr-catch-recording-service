# Manual Testing Guide: Running Locally with Docker Compose and `curl`

This guide covers starting the Catch Recording Service locally with Docker Compose and exercising it
manually with `curl` — the fisher (customer) APIs and the staff **Admin UI Support** APIs under
`/v1/admin`. For the full endpoint list see
[`docs/api-endpoints.md`](./api-endpoints.md); for configuration see
[`.env.example`](../.env.example) and `src/config.js`.

## What `compose.yml` starts

| Service                          | Image                                                      | Purpose                                                                                                                                                                                       |
| -------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mmo-cr-catch-recording-service` | built from this repo's `Dockerfile` (`development` target) | The API itself, on port `3001`                                                                                                                                                                |
| `mongodb`                        | `mongo:7.0.28`                                             | Operational persistence                                                                                                                                                                       |
| `floci`                          | `hectorvent/floci:latest-aws`                              | Local S3-compatible emulator for immutable submission artifacts. `compose/floci/start.d/10-setup-resources.sh` automatically creates the `mmo-cr-catch-recording-artifacts` bucket on startup |
| `redis`                          | `redis:7.2.3-alpine3.18`                                   | **Not used by this service** — left over from the generic CDP template; the approved Catch Recording architecture has no application cache (verified by `architecture-boundary.test.js`)      |

`compose.yml` already sets `MONGO_URI`, `CATCH_ARTIFACTS_BUCKET`, `CATCH_ARTIFACTS_FORCE_PATH_STYLE`, and
`AWS_ENDPOINT_URL` directly in the service's `environment:` block, plus AWS dummy credentials via
`compose/aws.env` (floci's well-known public test values, not real secrets). It does **not** set
the `ENTRA_*`/`AUTHORIZATION_*` settings, `REFERENCE_DATA_SERVICE_URL`, the admin switches (`ADMIN_ROUTES_ENABLED`,
`CHANNEL_CLIENT_MAP`, `AUDIT_OUTBOX_ENABLED`) — all of which default to off/unset — see
[Testing authenticated endpoints](#testing-authenticated-endpoints) below for why that matters and how to
add them.

## Prerequisites

- Docker and Docker Compose.
- `curl` (or any HTTP client).
- Optional: an Entra-compatible OIDC/JWKS endpoint, a User Profile Service (the mock) and a Reference Data
  Service (real or mock) if you want to exercise anything beyond `/health`/`/example` — see below.

## Starting the service

```bash
docker compose up --build -d
```

Check everything is up:

```bash
docker compose ps
```

Follow the application's logs:

```bash
docker compose logs -f mmo-cr-catch-recording-service
```

Stop everything (add `-v` to also drop the MongoDB data volume):

```bash
docker compose down
```

The service listens on `http://localhost:3001`. Every `curl` example in this guide uses a `CR_URL`
environment variable instead of hard-coding that address, so set it once per shell session:

```bash
export CR_URL=http://localhost:3001
```

## Testing unauthenticated endpoints (works immediately)

These endpoints require no configuration beyond `docker compose up`:

```bash
# Health probe
curl -i "$CR_URL/health"

# Generic example endpoints (skeleton template, not Catch Recording domain)
curl -i "$CR_URL/example"
curl -i "$CR_URL/example/some-id"

# The OpenAPI 3.1 contract for every endpoint in this guide, served live from the running service
curl -i "$CR_URL/openapi.json"
curl -i "$CR_URL/openapi.yaml"
```

Expected: `curl -i "$CR_URL/health"` returns `200` with `{"message":"success"}`.

## Testing authenticated endpoints

Every `/v1/catch-records...` and `/v1/vessels/{vesselId}/...` endpoint requires a valid, signed **Microsoft
Entra External ID access token** (a _customer_ token); every `/v1/admin/...` endpoint requires a valid
**workforce (staff) tenant** token. Fixed static tokens such as `read-token` are **not supported** and are
rejected with `401`. The service picks the tenant by the exact token `iss`, validates the token locally against
that tenant's published keys, then reads the caller's roles and the role-to-capability definitions from the
User Profile Service (the mock is unauthenticated; the incoming token is never forwarded to it). The caller
kind (`user` or `staff`) comes from the validating tenant, never from a claim: a customer token is refused on
`/v1/admin` and a staff token is refused on fisher-only routes with `403 CALLER_KIND_NOT_PERMITTED`. The
caller's `Authorization` header **is** forwarded to the Reference Data Service. See
[`docs/entra-authentication.md`](./entra-authentication.md).

### Without Entra configured

By default (plain `docker compose up`) the `ENTRA_*` settings are unset, which is permitted only for local
development, so every authenticated request fails safely (and every `/v1/admin` route is not even registered,
because `ADMIN_ROUTES_ENABLED` defaults to `false`):

```bash
curl -i "$CR_URL/v1/catch-records" -H "Authorization: Bearer <any-token>"
```

Expected: `401` with a safe `AUTHENTICATION_REQUIRED` body and `WWW-Authenticate: Bearer`.

### With Entra, a User Profile Service and a Reference Data Service configured (fisher APIs)

Automated tests never call live Microsoft Entra: they sign synthetic tokens with throwaway local keys
(`src/authentication/entra/entra-test-fixtures.js`). For manual testing you need an OIDC provider whose
metadata URL, issuer and audience you configure, and a token it issued for the configured audience; this
repository does not ship a token generator and **no reusable token is documented**. Wire the services in
**without editing the committed `compose.yml`** by creating a `docker-compose.override.yml`:

```yaml
services:
  mmo-cr-catch-recording-service:
    environment:
      ENTRA_USER_ISSUER: <expected-token-issuer>
      ENTRA_USER_AUDIENCE: <catch-recording-api-audience>
      ENTRA_USER_OIDC_METADATA_URL: <openid-configuration-url>
      ENTRA_USER_ID_CLAIM: oid
      ENTRA_METADATA_REFRESH_INTERVAL_SECONDS: 3600
      ENTRA_MINIMUM_REFRESH_INTERVAL_SECONDS: 60
      ENTRA_REQUEST_TIMEOUT_MS: 2000
      AUTHORIZATION_USER_ROLES_URL_TEMPLATE: http://mmo-cr-user-profile-service:3001/users/{entraObjectId}/roles
      AUTHORIZATION_ROLE_DEFINITIONS_URL: http://mmo-cr-user-profile-service:3001/roles-definitions/services/catch-recording
      AUTHORIZATION_USER_ROLE_CACHE_MAXIMUM_ENTRIES: 1000
      AUTHORIZATION_ROLE_DEFINITIONS_CACHE_TTL_SECONDS: 300
      AUTHORIZATION_ROLE_DEFINITIONS_CACHE_MAXIMUM_STALE_SECONDS: 900
      REFERENCE_DATA_SERVICE_URL: http://mmo-cr-reference-data-service:3002
    networks:
      - cdp-tenant
```

`ENTRA_ISSUER`/`ENTRA_AUDIENCE`/`ENTRA_OIDC_METADATA_URL` remain as deprecated fallbacks for the
`ENTRA_USER_*` names, and `REFERENCE_DATA_SERVICE_TOKEN` is deprecated and unused (the Reference Data Service
is called with the inbound caller's token, so the token you send must be accepted by it).

Join those services to the same external `cdp-tenant` network this repo's `compose.yml` already defines,
then restart:

```bash
docker compose up --build -d
```

Now the full journey can be exercised with `curl`. The variables below are illustrative — substitute
values your configured identity provider, User Profile Service and Reference Data Service actually accept/recognise:

```bash
export CR_URL=http://localhost:3001
export TOKEN="<TOKEN>"                             # an Entra access token for the configured audience
export VESSEL_ID="<VESSEL_ID>"                      # a vessel ID your Reference Data Service resolves and authorises for the token's user
export PORT_ID="<PORT_ID>"                          # an active port GUID known to the Reference Data Service
export GEAR_ID="<GEAR_ID>"                          # an active gear GUID known to the Reference Data Service
export CHARACTERISTIC_ID="<CHARACTERISTIC_ID>"      # a characteristicId belonging to $GEAR_ID
export STATISTICAL_AREA_ID="<STATISTICAL_AREA_ID>"  # a statistical-area id known to the Reference Data Service
export SPECIES_ID="<SPECIES_ID>"                    # an active species GUID known to the Reference Data Service
```

### Catch Record lifecycle

Source: `src/routes/catch-records.js`. Full contracts:
[`docs/canonical-catch-record.md`](./canonical-catch-record.md),
[`docs/catch-recording-lifecycle.md`](./catch-recording-lifecycle.md) and the other
`docs/catch-recording-*.md` files.

```bash
# Create the first persistent DRAFT Catch Record for a vessel.
# Payload: { "vesselId": string, required; "catchRecordReference": string, optional }.
# catchRecordReference, if supplied, must match the approved GBR-{RSS}-{DDMMYY}-{HHMMSS} format and be
# unique - omit it to let the service generate one. Optional "channel" (web|app|helpline|automated) is only
# accepted if the calling Entra client registration is permitted it by CHANNEL_CLIENT_MAP; an unmapped
# client may only create "app" records, and the default is "app". Idempotency-Key header is optional.
curl -i -X POST "$CR_URL/v1/catch-records" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"vesselId\": \"$VESSEL_ID\"}"

# -> capture the returned "id" as CATCH_RECORD_ID and "version" as VERSION
export CATCH_RECORD_ID="<CATCH_RECORD_ID>"
export VERSION=1

# List your own Catch Records (query: limit default 20/max 100, optional status filter)
curl -i "$CR_URL/v1/catch-records?limit=20" \
  -H "Authorization: Bearer $TOKEN"

# Retrieve one Catch Record
curl -i "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN"

# Combined lifecycle/audit history (query: limit default 20/max 100, OR page/pageSize which adds
# "pagination" to the response; the two forms are mutually exclusive)
curl -i "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/history?limit=20" \
  -H "Authorization: Bearer $TOKEN"
```

#### Saving a section (`PATCH`)

Every `PATCH` requires the current `version` in `If-Match`, and a body shaped
`{ "section": "<name>", "data": <section payload> }` where `<name>` is one of `trip`, `pairFishing`,
`gears`, `speciesNotLanded` (`gears` and `speciesNotLanded` take an array `data`; every other section
takes an object). A successful save returns the updated Catch Record and its new `version`.

```bash
# trip — a complete section object. startedAndFinishedToday:true discards dateStarted/dateEnded
# (server-recomputed); set it to false to supply explicit ISO dates instead.
curl -i -X PATCH "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: $VERSION" \
  -d "{
    \"section\": \"trip\",
    \"data\": {
      \"startedAndFinishedToday\": true,
      \"departurePort\": { \"id\": \"$PORT_ID\" },
      \"returnPort\": { \"id\": \"$PORT_ID\" }
    }
  }"

# pairFishing — enabled:false requires pairVessel/pairSkipperName to be null or absent;
# enabled:true requires both as non-empty strings.
curl -i -X PATCH "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: $VERSION" \
  -d '{
    "section": "pairFishing",
    "data": { "enabled": false, "pairVessel": null, "pairSkipperName": null }
  }'

# gears — an array. Each entry needs gear.id; statisticalArea/characteristics/speciesCaught are optional.
curl -i -X PATCH "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: $VERSION" \
  -d "{
    \"section\": \"gears\",
    \"data\": [
      {
        \"gear\": { \"id\": \"$GEAR_ID\" },
        \"statisticalArea\": { \"id\": \"$STATISTICAL_AREA_ID\" },
        \"characteristics\": [
          { \"characteristicId\": \"$CHARACTERISTIC_ID\", \"value\": 9 }
        ],
        \"speciesCaught\": [
          {
            \"id\": \"$SPECIES_ID\",
            \"weightAboveMinimumKg\": 120.5,
            \"weightBelowMinimumKg\": 4,
            \"weightLegallyDiscardedKg\": null,
            \"weightPrecision\": \"oneDecimalPlace\"
          }
        ]
      }
    ]
  }"

# speciesNotLanded — a root-level, trip-wide array (not tied to any gear).
curl -i -X PATCH "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: $VERSION" \
  -d "{
    \"section\": \"speciesNotLanded\",
    \"data\": [
      {
        \"id\": \"$SPECIES_ID\",
        \"weightAboveMinimumKg\": null,
        \"weightBelowMinimumKg\": 2.5,
        \"weightLegallyDiscardedKg\": null,
        \"weightPrecision\": \"oneDecimalPlace\"
      }
    ]
  }"
```

#### Complete mobile replacement (`PUT`)

`PUT` replaces every client-owned section in one call (max payload 1 MB) — `vessel`, `trip`,
`pairFishing`, `gears`, and `speciesNotLanded` are all required top-level keys, each shaped as above
(`vessel` needs only `{ "id": "<VESSEL_ID>" }`; the Reference Data Service resolves/validates the rest).
Also requires `If-Match`.

```bash
curl -i -X PUT "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "If-Match: $VERSION" \
  -d "{
    \"vessel\": { \"id\": \"$VESSEL_ID\" },
    \"trip\": {
      \"startedAndFinishedToday\": true,
      \"departurePort\": { \"id\": \"$PORT_ID\" },
      \"returnPort\": { \"id\": \"$PORT_ID\" }
    },
    \"pairFishing\": { \"enabled\": false, \"pairVessel\": null, \"pairSkipperName\": null },
    \"gears\": [
      {
        \"gear\": { \"id\": \"$GEAR_ID\" },
        \"statisticalArea\": { \"id\": \"$STATISTICAL_AREA_ID\" },
        \"characteristics\": [
          { \"characteristicId\": \"$CHARACTERISTIC_ID\", \"value\": 9 }
        ],
        \"speciesCaught\": []
      }
    ],
    \"speciesNotLanded\": []
  }"
```

#### Lifecycle transitions and submission artifacts

```bash
# Submit — generates the immutable JSON snapshot and PDF receipt. Requires If-Match;
# Idempotency-Key is optional (safe to replay with the same key).
curl -i -X POST "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/submission" \
  -H "Authorization: Bearer $TOKEN" \
  -H "If-Match: $VERSION" \
  -H "Idempotency-Key: $(uuidgen)"

# List every submission version's artifact metadata (no artifact body)
curl -i "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/submissions" \
  -H "Authorization: Bearer $TOKEN"

# Retrieve one immutable artifact body (artifactType is "json" or "pdf") as an attachment download
curl -i "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/submissions/1/json" \
  -H "Authorization: Bearer $TOKEN" \
  -o snapshot.json

curl -i "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/submissions/1/pdf" \
  -H "Authorization: Bearer $TOKEN" \
  -o receipt.pdf

# Start an in-place amendment (SUBMITTED -> DRAFT). Requires If-Match and a JSON body with a required
# amendmentReason (1-500 characters of plain text, no control characters); Idempotency-Key is optional. The reason is stored
# at the root of the catch record. Amendment saves reuse the PATCH route above; resubmission reuses
# the POST .../submission route above.
curl -i -X POST "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/edit-start" \
  -H "Authorization: Bearer $TOKEN" \
  -H "If-Match: $VERSION" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"amendmentReason":"Corrected landing weight"}'

# Abandon an eligible, never-submitted DRAFT. Requires If-Match. Returns 204, idempotent.
curl -i -X DELETE "$CR_URL/v1/catch-records/$CATCH_RECORD_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "If-Match: $VERSION"
```

### Vessel favourites and skippers

Source: `src/routes/vessel-profiles.js`. Full contract:
[`docs/catch-recording-vessel-profiles.md`](./catch-recording-vessel-profiles.md).

```bash
# Favourite gears — list returns { vesselId, favouriteGearIds } (empty array until something is added)
curl -i "$CR_URL/v1/vessels/$VESSEL_ID/favourite-gears" \
  -H "Authorization: Bearer $TOKEN"

# Add a favourite gear (gearId must be a valid, active gear in the Reference Data Service)
curl -i -X POST "$CR_URL/v1/vessels/$VESSEL_ID/favourite-gears" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"gearId\": \"$GEAR_ID\"}"

# Remove it again (safe to repeat)
curl -i -X DELETE "$CR_URL/v1/vessels/$VESSEL_ID/favourite-gears/$GEAR_ID" \
  -H "Authorization: Bearer $TOKEN"

# Favourite species — same list/add/remove shape, keyed on speciesId
curl -i "$CR_URL/v1/vessels/$VESSEL_ID/favourite-species" \
  -H "Authorization: Bearer $TOKEN"

curl -i -X POST "$CR_URL/v1/vessels/$VESSEL_ID/favourite-species" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"speciesId\": \"$SPECIES_ID\"}"

curl -i -X DELETE "$CR_URL/v1/vessels/$VESSEL_ID/favourite-species/$SPECIES_ID" \
  -H "Authorization: Bearer $TOKEN"

# Favourite ports — same list/add/remove shape, keyed on portId
curl -i "$CR_URL/v1/vessels/$VESSEL_ID/favourite-ports" \
  -H "Authorization: Bearer $TOKEN"

curl -i -X POST "$CR_URL/v1/vessels/$VESSEL_ID/favourite-ports" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"portId\": \"$PORT_ID\"}"

curl -i -X DELETE "$CR_URL/v1/vessels/$VESSEL_ID/favourite-ports/$PORT_ID" \
  -H "Authorization: Bearer $TOKEN"

# Vessel-owned skippers — name is required; phoneNumber/email are each optional
curl -i "$CR_URL/v1/vessels/$VESSEL_ID/skippers" \
  -H "Authorization: Bearer $TOKEN"

curl -i -X POST "$CR_URL/v1/vessels/$VESSEL_ID/skippers" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "Jane Doe", "phoneNumber": "01234 567890", "email": "jane.doe@example.com"}'

# -> capture the returned skipper's "id" as SKIPPER_ID
curl -i -X DELETE "$CR_URL/v1/vessels/$VESSEL_ID/skippers/<SKIPPER_ID>" \
  -H "Authorization: Bearer $TOKEN"
```

See [`docs/catch-recording-vessel-profiles.md`](./catch-recording-vessel-profiles.md) and
[`docs/api-endpoints.md`](./api-endpoints.md) for the full request/response contract of every endpoint.

## Testing the Admin (staff) APIs

Source: `src/routes/admin-catch-records.js`, `admin-catch-entries.js`, `admin-exports.js`. Full contract:
[`docs/api-endpoints.md`](./api-endpoints.md#admin-staff-apis); design in
[ADR 0002](./adr/0002-workforce-tenant-staff-authentication.md),
[ADR 0003](./adr/0003-admin-search-strategy.md) and
[ADR 0004](./adr/0004-history-single-source-of-truth-and-audit-outbox.md).

The Admin UI endpoints are **cross-owner and read-only** (except adding notes and staff amendments), only ever
return records that have been **submitted at least once**, and every response carries `Cache-Control: no-store`.

### Enabling them locally

They need everything in the fisher override above **plus** the following in `docker-compose.override.yml`:

```yaml
services:
  mmo-cr-catch-recording-service:
    environment:
      # Roll-back switch. Default false: the /v1/admin routes are not registered.
      ADMIN_ROUTES_ENABLED: 'true'
      # Workforce (staff) tenant - set all three or none. Must differ from the customer issuer.
      ENTRA_STAFF_ISSUER: <expected-staff-token-issuer>
      ENTRA_STAFF_AUDIENCE: <staff-api-audience>
      ENTRA_STAFF_OIDC_METADATA_URL: <staff-openid-configuration-url>
      # Required (non-empty) when ADMIN_ROUTES_ENABLED is true. Maps an Entra client registration id
      # (azp/appid claim) to the channels it may stamp on records it creates.
      CHANNEL_CLIENT_MAP: '{"<fisher-app-client-id>":{"permitted":["app"],"default":"app"},"<web-client-id>":{"permitted":["web"],"default":"web"}}'
      # Optional
      LATE_SUBMISSION_THRESHOLD_DAYS: 3 # unset = no record is ever flagged "late"
      EXPORT_MAX_ROWS: 50000 # CSV export cap
      ADMIN_FACET_CACHE_TTL_SECONDS: 300
      BUSINESS_TIMEZONE: Europe/London
      # Audit events (off by default; only enable if a User Profile Service POST /v1/audit-events and
      # USER_PROFILE_SERVICE_URL/USER_PROFILE_SERVICE_TOKEN exist)
      AUDIT_OUTBOX_ENABLED: 'false'
```

With `ENTRA_STAFF_*` unset every admin route answers `401`. Staff roles in the User Profile Service use a
placeholder vessel part (for example `admin--HelplineTeam`) and must grant one or more of the six staff
capabilities: `catch-record.admin.read`, `.read-history`, `.read-breakdown`, `.note`, `.amend` and `.export`.

The records to search only exist once a fisher has **submitted** them, so first create, complete and submit at
least one record with a customer token using the sections above (the PDF/JSON artifacts need floci).

```bash
export STAFF_TOKEN="<STAFF_TOKEN>"          # a workforce-tenant access token for ENTRA_STAFF_AUDIENCE
export REFERENCE="<GBR-RSS-DDMMYY-HHMMSS>"  # a submitted record's catchRecordReference (case-insensitive)
```

### Search, detail, submissions, history and notes

```bash
# Search. Filters: s, vessel, createdBy, adminPort (contains, max 64; under 3 characters needs another
# filter, else 400 SEARCH_TERM_TOO_SHORT), tripEndFrom/tripEndTo (YYYY-MM-DD, else 400 INVALID_DATE),
# vesselId, createdByUserId, repeatable status (received|amended|late) and channel
# (web|app|helpline|automated), page (1), pageSize (10, max 100), sort (tripEndDate default, reference,
# vesselName, createdAt; "-" prefix reverses).
curl -i "$CR_URL/v1/admin/catch-records?s=fv&status=received&status=late&channel=app&sort=-createdAt" \
  -H "Authorization: Bearer $STAFF_TOKEN"

# One submission from its immutable snapshot (?submission=N, default latest; 1 = the original)
curl -i "$CR_URL/v1/admin/catch-records/$REFERENCE?submission=1" \
  -H "Authorization: Bearer $STAFF_TOKEN"

# Every submission version, newest first, with artifact availability
curl -i "$CR_URL/v1/admin/catch-records/$REFERENCE/submissions" \
  -H "Authorization: Bearer $STAFF_TOKEN"

# Trip timeline, newest first (needs catch-record.admin.read-history; pageSize default 5, max 100)
curl -i "$CR_URL/v1/admin/catch-records/$REFERENCE/history?page=1&pageSize=5" \
  -H "Authorization: Bearer $STAFF_TOKEN"

# Staff notes, newest first (pageSize default 50, max 100)
curl -i "$CR_URL/v1/admin/catch-records/$REFERENCE/notes" \
  -H "Authorization: Bearer $STAFF_TOKEN"

# Add an immutable note (needs catch-record.admin.note). Text is trimmed, 1-2,000 characters of plain text;
# invalid text is a 422 with details[0] { path: "text", code, message }. Idempotency-Key replays the same
# note. Returns 201 and appends a NOTE_ADDED history event. Notes are never visible to fishers.
curl -i -X POST "$CR_URL/v1/admin/catch-records/$REFERENCE/notes" \
  -H "Authorization: Bearer $STAFF_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"text": "Called the skipper to confirm the landing weight."}'
```

An unknown reference, a never-submitted draft or an unknown submission number is `404 CATCH_RECORD_NOT_FOUND`.

### Trip breakdown (one row per gear and catch)

```bash
# Needs catch-record.admin.read-breakdown. Filters: s, vessel, adminPort, species, gearType, port (departure OR
# return; name or code), tripEndFrom/tripEndTo, weightMin/weightMax (>= 0), page, pageSize, sort
# (-tripEndDate default, reference, vesselName, species, gearType, weightKg). A filter matching over
# 5,000 values is 400 FILTER_TOO_BROAD.
curl -i "$CR_URL/v1/admin/catch-entries?species=cod&weightMin=10&tripEndFrom=2026-01-01" \
  -H "Authorization: Bearer $STAFF_TOKEN"
```

### Stored artifacts and CSV exports (`catch-record.admin.export`)

```bash
# Stored PDF receipt / JSON snapshot as attachments - never regenerated; each download is audited.
# A missing artifact is 404 ARTIFACT_NOT_AVAILABLE.
curl -i "$CR_URL/v1/admin/catch-records/$REFERENCE/submissions/1/pdf" \
  -H "Authorization: Bearer $STAFF_TOKEN" -o receipt.pdf
curl -i "$CR_URL/v1/admin/catch-records/$REFERENCE/submissions/1/json" \
  -H "Authorization: Bearer $STAFF_TOKEN" -o snapshot.json

# Streamed CSV of the records the search filters match (paging ignored, sort honoured)
curl -i "$CR_URL/v1/admin/catch-records/export?status=received" \
  -H "Authorization: Bearer $STAFF_TOKEN" -o catch-records.csv

# Streamed CSV of the trip breakdown (needs BOTH catch-record.admin.export and .read-breakdown)
curl -i "$CR_URL/v1/admin/catch-entries/export?species=cod" \
  -H "Authorization: Bearer $STAFF_TOKEN" -o catch-entries.csv
```

Check the CSVs for UTF-8 RFC 4180 output, a `Content-Disposition` filename of `catch-records-<yyyy-mm-dd>.csv` /
`catch-entries-<yyyy-mm-dd>.csv`, and that text cells starting `=`, `+`, `-`, `@`, tab or CR are prefixed with
`'`. A filter matching more than `EXPORT_MAX_ROWS` rows is `422 EXPORT_TOO_LARGE` (`details[0].limit`, no count).

### Staff amendments (`catch-record.admin.amend`)

`PUT`, `PATCH`, `POST .../submission` and `POST .../edit-start` on `/v1/catch-records/{catchRecordId}` also
accept a **staff** token holding `catch-record.admin.amend`, using the record's internal `id` (not the
reference) and the same `If-Match` / body rules as the fisher examples above. The record must have been
submitted at least once (`403 ADMIN_ACTION_NOT_PERMITTED` for a never-submitted draft). `POST` create,
`DELETE` abandon and all fisher `GET` routes remain refused for staff (`403 CALLER_KIND_NOT_PERMITTED`).

```bash
export CATCH_RECORD_ID="<CATCH_RECORD_ID>"   # the record's id, from the admin detail response

curl -i -X POST "$CR_URL/v1/catch-records/$CATCH_RECORD_ID/edit-start" \
  -H "Authorization: Bearer $STAFF_TOKEN" \
  -H "If-Match: $VERSION" \
  -H "Content-Type: application/json" \
  -d '{"amendmentReason":"Corrected on behalf of the skipper"}'
```

Verify attribution afterwards: the admin submissions/history show the staff actor and a `helpline` channel on the
resubmission, while the fisher's own history and PDF show `MMO staff` and the owner JSON download redacts the
staff identity.

### Other things to check

- **Role separation:** a customer token on any `/v1/admin/...` route, and a staff token on a fisher-only route,
  must be `403 CALLER_KIND_NOT_PERMITTED`; a token from either tenant with the wrong issuer/audience is `401`.
- **Assisted access** (staff acting as a fisher via `X-Assisted-Access-Grant`) is **not implemented**
  ([ADR 0005](./adr/0005-assisted-access-impersonation.md)).
- **Pre-existing data:** records submitted before the Admin fields existed must be migrated before the admin APIs
  show them correctly. In a local database run, in order, `npm run migrate:preflight`,
  `npm run migrate:backfill-admin-metadata -- --dry-run` (then without `--dry-run`),
  `npm run migrate:rebuild-catch-entries` and `npm run migrate:reconcile` (set `MONGO_URI`/`MONGO_DATABASE` and
  `CATCH_ARTIFACTS_*` as for the service). See
  [Admin metadata migration](./catch-recording-operational-runbook.md#admin-metadata-migration-admin-ui-support).
- **Audit outbox:** with `AUDIT_OUTBOX_ENABLED=true`, lifecycle, artifact-download and export events are queued in
  the `audit-outbox` collection and relayed to the User Profile Service; see
  [Audit outbox](./catch-recording-operational-runbook.md#audit-outbox).

## Troubleshooting

| Symptom                                                                                   | Likely cause                                                                                                                      | Check                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `curl: (7) Failed to connect to ...` / `$CR_URL` unreachable                              | The container isn't up yet, or failed to start, or `$CR_URL` is unset/wrong                                                       | `docker compose ps`, `docker compose logs mmo-cr-catch-recording-service`, `echo $CR_URL`                                                                             |
| `401 AUTHENTICATION_REQUIRED` on every `/v1/...` call                                     | The `ENTRA_*` settings are unset, or the token is not a valid Entra access token for the configured issuer/audience               | Confirm your override file is applied (`docker compose config` shows the merged environment) and the target service is reachable from inside the `cdp-tenant` network |
| `503 DEPENDENCY_UNAVAILABLE` on draft creation or favourite endpoints                     | `REFERENCE_DATA_SERVICE_URL` unset or unreachable, or the caller token is rejected by the Reference Data Service                  | Same as above, for the Reference Data Service                                                                                                                         |
| Artifact/submission errors                                                                | The floci S3 emulator isn't healthy yet                                                                                           | `docker compose ps` — the application container has a `depends_on: floci: condition: service_healthy` dependency, so this should be rare                              |
| MongoDB connection errors                                                                 | MongoDB container not yet accepting connections                                                                                   | `docker compose logs mongodb`                                                                                                                                         |
| `401` on every `/v1/admin/...` call                                                       | `ENTRA_STAFF_*` unset, the token is from the wrong tenant, or `ADMIN_ROUTES_ENABLED` is not `true` (routes are then unregistered) | `docker compose config`; confirm issuer/audience match the staff tenant token                                                                                         |
| `403 CALLER_KIND_NOT_PERMITTED` / `403` on admin routes                                   | Customer token on an admin route (or staff token on a fisher route), or the staff role lacks the capability                       | Check the role definition in the User Profile Service for the `catch-record.admin.*` capability                                                                       |
| `400 SEARCH_TERM_TOO_SHORT` / `INVALID_DATE` / `FILTER_TOO_BROAD`, `422 EXPORT_TOO_LARGE` | Admin search/export validation rules                                                                                              | Use 3+ characters or add a date range, `YYYY-MM-DD` dates, narrower filters                                                                                           |
| Admin search returns nothing for known records                                            | Record never submitted, or pre-Admin data not migrated                                                                            | Submit it; run the `migrate:*` scripts                                                                                                                                |
| Service fails to start with admin enabled                                                 | `CHANNEL_CLIENT_MAP` empty/invalid, or only some `ENTRA_STAFF_*` values set                                                       | `docker compose logs mmo-cr-catch-recording-service`                                                                                                                  |
