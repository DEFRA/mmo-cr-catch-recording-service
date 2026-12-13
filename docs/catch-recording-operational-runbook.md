# Catch Recording Service — Operational Runbook

> Produced by Phase 9, Step 40 (`design/github-prompts/step-40-complete-release-readiness.md`). Grounded
> only in confirmed repository behaviour (`src/config.js`, `src/server.js`, `src/plugins/`) — it does not
> invent a support rota, escalation contact, or deployment procedure that is not recorded anywhere in this
> repository (see `docs/catch-recording-known-risks.md` for that gap).

## Service summary

Node.js 24 / Hapi 21 backend API, MongoDB 7 persistence, S3-compatible object storage for immutable
submission artifacts (JSON snapshots and PDF receipts). A DEFRA Core Delivery Platform (CDP) service —
deployment infrastructure, container orchestration, and network ingress are owned by the CDP platform, not
by application code in this repository.

## Health and readiness

- `GET /health` — unauthenticated, dependency-free, returns `{ "message": "success" }` with a `200`.
  Intentionally has no MongoDB/Reference-Data-Service/object-storage dependency check, matching the
  mandatory DEFRA constraint that `/health` stay fast and dependency-safe for platform probing.
- No separate `/ready`/`/live` split exists in this repository — `/health` is the only platform probe
  target.

## Configuration reference (`src/config.js`)

All configuration is convict-validated (`strict`) at startup — the process fails fast on an invalid or
missing mandatory value rather than starting in a partially-configured state. Key groups:

| Group                                 | Purpose                                                                                                   | Notes                                                                                                                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`/`port`                         | Hapi bind address                                                                                         | —                                                                                                                                                                                                    |
| `mongo.mongoUrl`/`mongo.databaseName` | MongoDB connection                                                                                        | `src/plugins/mongodb.js` creates every required collection index on startup (`ensureCatchRecordIndexes`, `ensureCatchHistoryIndexes`, `ensureCatchIdempotencyIndexes`, `ensureVesselProfileIndexes`) |
| `entra.*` / `authorization.*`         | Entra token validation, OIDC/JWKS refresh, User Profile Service roles and role definitions, caches        | See `docs/entra-authentication.md`; the full group is mandatory outside local development                                                                                                            |
| `referenceData.*`                     | Reference Data Service client (base URL, service token, timeout, bounded retry)                           | Read-only; the Catch Recording Service never writes to this boundary                                                                                                                                 |
| `catchArtifacts.*`                    | S3-compatible bucket, region, endpoint override (for local emulators), `maxPdfRenderedItems` safety bound | No credential is configured directly — the AWS SDK default credential provider chain is used                                                                                                         |
| `businessTimezone`                    | IANA timezone for every server-controlled business date/time                                              | —                                                                                                                                                                                                    |
| `tracing.header`                      | CDP correlation-ID header name                                                                            | Propagated to the User Profile Service and Reference Data Service on every outbound call                                                                                                             |
| `log.*`                               | pino logging level/format/redaction                                                                       | —                                                                                                                                                                                                    |

## Diagnosing a dependency failure

Every external dependency failure is mapped to a distinct, safe `ApplicationError` category (never a raw
driver/HTTP error) — see `docs/error-handling.md` and `docs/catch-recording-reference-data.md`:

| Symptom (public error code / HTTP status)                  | Likely cause                                                                                                            | First diagnostic step                                                                                                                      |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `AUTHENTICATION_REQUIRED` / 401                            | Invalid or missing Entra access token, unusable identity claim, or the Entra metadata/JWKS source unavailable           | Check `authTokenValidations` by reason and `authSigningKeyRefreshes`; see `docs/entra-authentication.md`                                   |
| `ACCESS_DENIED` / 403                                      | No assigned role grants the required capability (or, for vessel routes, none for that vessel)                           | Check the user's roles and role definitions in the User Profile Service                                                                    |
| `DEPENDENCY_UNAVAILABLE` / 503 (authorization)             | User roles or role definitions unavailable, or definitions over maximum stale                                           | Check `authUserProfileRequests`, `authRoleDefinitionsCacheEvents` and User Profile Service health                                          |
| `DEPENDENCY_UNAVAILABLE` / 503 or `UPSTREAM_TIMEOUT` / 504 | Reference Data Service unreachable or slow                                                                              | Check `referenceData.baseUrl` connectivity; confirm `referenceData.timeoutMs`/`retryCount` are appropriate for current upstream latency    |
| `UPSTREAM_INVALID_RESPONSE` / 502                          | Reference Data Service returned a response that failed strict hand-rolled validation                                    | Inspect the Reference Data Service's own logs/version — this service never relaxes validation to work around a malformed upstream response |
| `ARTIFACT_OPERATION_FAILED` / 500                          | Object-storage (S3-compatible) write/read failure                                                                       | Check `catchArtifacts.bucketName`/`region`/`endpoint` and the bucket's own availability/IAM permissions                                    |
| `VERSION_CONFLICT` / 409                                   | Concurrent update lost the optimistic-concurrency race                                                                  | Expected, recoverable behaviour — instruct the caller to re-fetch and retry with the current version                                       |
| `IDEMPOTENCY_CONFLICT` / 409                               | A reused `Idempotency-Key` was sent with different request content, or a duplicate-prone request is already in progress | Instruct the caller to use a new key for a genuinely different request, or retry after the in-progress request completes                   |

No raw MongoDB, S3, or upstream-HTTP error, stack trace, or internal detail is ever returned to a caller
(`src/plugins/error-mapping.js` is the single central boundary — see `docs/error-handling.md`).

## Recovery behaviour already built in (no manual intervention required)

- **Submission/resubmission retry**: deterministic artifact keys and a check-existing-artifact-first
  strategy mean a retried submission request reuses the already-committed JSON/PDF rather than creating a
  duplicate or inconsistent artifact (`docs/catch-recording-submission.md`).
- **Targeted idempotency**: `Idempotency-Key` (optional, on draft creation, submission, edit-start,
  resubmission, favourite/skipper addition, completion) lets a retried request safely replay its original
  outcome rather than re-executing a duplicate-prone operation.
- **Optimistic concurrency**: every existing-record mutation requires an `If-Match` expected version;
  a stale version is rejected deterministically (`409 VERSION_CONFLICT`), never silently overwritten.

## Logs and correlation

Structured pino logging (ECS format) via `request-logger`/`request-tracing` plugins; every request/response
and outbound dependency call carries the CDP tracing header (`tracing.header`, default
`x-cdp-request-id`) for correlation. Logs never include credentials, tokens, complete Catch Records,
complete skipper payloads, PDF content, or raw dependency responses (see `docs/configuration-decisions.md`
→ "Security and privacy").

## Admin metadata migration (Admin UI Support)

Records submitted before the Admin UI Support fields existed are back-filled by one-off, resumable scripts in
`scripts/` (logic in `src/catch-recording/migration/`). They are **never run against production by
development**; the release team runs them per environment. Every script prints one JSON report to stdout
(progress goes to stderr) and exits non-zero when a record failed or a check failed.

| Command                                     | Effect                                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run migrate:preflight`                 | Read-only checks: case-colliding references, submitted-record count, missing snapshot metadata, owner display-name sample, trigram index estimate (always **Blocked**) |
| `npm run migrate:backfill-admin-metadata`   | Fills only **absent** admin fields (creator snapshot, channel, late flag, receipt time, `submissions[]`, vessel admin port) and sets `adminMetadataVersion = 1`        |
| `npm run migrate:backfill-history-sequence` | Optional: gives legacy history events a `sequence` from the record's `historySequence` counter                                                                         |
| `npm run migrate:rebuild-catch-entries`     | Rebuilds the `catch-entries` read model from each record's latest submitted JSON snapshot (stale rows removed)                                                         |
| `npm run migrate:reconcile`                 | Read-only reconciliation checks; its report is the release evidence                                                                                                    |

Options (pass after `--`): `--dry-run` (report only, no writes), `--record <id>` (one record), `--after <id>`
(resume after the last processed `_id`, reported as `lastId`), `--batch-size <1..1000>` (default 500) and, for
reconcile, `--skip-snapshots`. A record is updated with a version-guarded `updateOne`, so a concurrent write is
skipped (`skippedConcurrent`) and picked up on the next run; a per-record failure is isolated and reported by
error name only. Re-running is always safe and never overwrites a live value.

Environment (see `docs/configuration-decisions.md`): `MONGO_URI`/`MONGO_DATABASE` and `CATCH_ARTIFACTS_*` as the
service; `USER_PROFILE_SERVICE_URL` + `USER_PROFILE_SERVICE_TOKEN` (creator display names; optional — unresolved
names are reported as `displayNameUnresolved`); `BACKFILL_REFERENCE_DATA_BEARER_TOKEN` (vessel admin port;
optional — reported as `vesselSnapshotUnavailable`).

**Deployment order.**

1. Deploy the release (new-field writers) with `ADMIN_ROUTES_ENABLED=false`.
2. `migrate:preflight`; resolve any failure.
3. `migrate:backfill-admin-metadata -- --dry-run`, review the report and gaps, then run it for real.
4. Optionally `migrate:backfill-history-sequence`.
5. `migrate:rebuild-catch-entries`.
6. Re-run `migrate:backfill-admin-metadata` as a final pass so records submitted during the migration also carry
   the marker (reconciliation check 1 depends on it).
7. `migrate:reconcile`; store the output in `docs/catch-recording-release-evidence.md`.
8. Set `ADMIN_ROUTES_ENABLED=true`.

**Rollback.** Set `ADMIN_ROUTES_ENABLED=false` (and `AUDIT_OUTBOX_ENABLED=false` when the outbox exists). The
migration is additive and non-destructive; a failed or interrupted run is simply re-run.

**Known quirk.** Legacy history events sequenced by the back-fill receive numbers higher than events already
sequenced by live writes; their `timestamp` remains the authority for chronology. Interrupted runs may leave
gaps in `sequence`, never duplicates.

## Audit outbox

Audit events (Admin UI Support F-10, ADR 0004) are queued in the `audit-outbox` collection and relayed to the User
Profile Service `POST /v1/audit-events`. Nothing is queued while `AUDIT_OUTBOX_ENABLED=false` (the default).

**Enable only when** the User Profile Service audit endpoint is deployed, `USER_PROFILE_SERVICE_URL` (https) and
`USER_PROFILE_SERVICE_TOKEN` are set, and its `202`/`207` response contract has been confirmed (the relay reads a
`207` as `{ "results": [{ "eventId", "status": "accepted" | "duplicate" | ... }] }`; an unreadable `207` retries the
whole batch). With the flag on but no URL or token, events are queued and the service logs
`Audit outbox enabled but the User Profile Service URL or token is not set`.

**Behaviour.** One instance at a time delivers (the `audit-outbox-relay` `mongo-locks` lock; it frees itself after
about two minutes if an instance dies). Each cycle (`AUDIT_RELAY_POLL_INTERVAL_MS`) sends due entries oldest first in
batches of `AUDIT_RELAY_BATCH_SIZE`; delivery is idempotent on `eventId`, so a restart or repeat is safe. A failed
attempt is retried after `AUDIT_RELAY_BACKOFF_BASE_MS` doubling up to `AUDIT_RELAY_BACKOFF_MAX_MS`. Delivered
entries are removed after 7 days. Ordering is best effort, not guaranteed.

**Monitor.**

| Signal                                                                  | Meaning                                                                                         |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| log `audit-outbox-stats` (`pendingCount`, `oldestPendingAgeSeconds`)    | Written after a cycle that delivered or failed events                                           |
| log `audit-outbox-oldest-pending-over-threshold` (error, `alert: true`) | **Alert:** the oldest undelivered event is older than `AUDIT_ALERT_OLDEST_PENDING_MINUTES` (15) |
| metrics `AuditEventsDelivered`, `AuditDeliveryFailures`                 | Per-cycle counts; a sustained failure rate means the downstream or the credential is bad        |
| log `audit-outbox-enqueue-failed` (`eventId`)                           | An event could not be queued; the catch operation succeeded but its audit event is missing      |
| log `audit-relay-cycle-failed`                                          | The relay hit a database fault; the next cycle retries                                          |

**Respond to the alert.** Check the downstream status and `USER_PROFILE_SERVICE_TOKEN`; `lastErrorCode` on the stuck
`audit-outbox` entries (`HTTP_<status>`, `TIMEOUT`, `NETWORK`, `UNREADABLE_RESPONSE`, `REJECTED`) names the cause.
Entries are retried indefinitely; they are never dropped. A **poison event** the downstream rejects holds back only
itself when the downstream answers `207` per event, but a whole-batch failure (for example `400`) also delays the
events batched with it - there is no dead-letter state, so this is covered by the oldest-pending alert. If one event
is stuck, raise it with the User Profile Service team; do not delete it without an audit decision.

**Rollback.** Set `AUDIT_OUTBOX_ENABLED=false`: emission and delivery stop; queued entries are kept and resume
when it is turned on again.

## Known operational gaps

See `docs/catch-recording-known-risks.md` for the confirmed gaps (performance targets, retention/
privacy schedule, formal support/escalation model) that this runbook cannot resolve because no
authoritative decision exists anywhere in the repository.
