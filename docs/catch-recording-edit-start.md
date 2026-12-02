# Catch Recording edit-start (in-place amendment)

> Produced by Phase 8, Step 37
> (`design/github-prompts/step-37-implement-edit-start-and-in-place-amendment.md`). Owned by
> `src/catch-recording/controller/start-catch-record-edit.js`. The underlying decisions are recorded in
> [`docs/configuration-decisions.md`](./configuration-decisions.md) → "Phase 8 decisions" → "Step 37".

## Endpoint

```http
POST /v1/catch-records/{catchRecordId}/edit-start
```

The request body is a JSON object with one required field, `amendmentReason`: a string of 1–200
characters made up only of letters, digits and spaces (trimmed before validation; unknown keys are
rejected, a missing or invalid body is a `400`). The reason is stored as the root-level
`amendmentReason` field of the catch record, is server-owned (never settable through `PUT`/`PATCH`),
and is overwritten by each new amendment. It is included in the idempotency fingerprint, so replaying
the same `Idempotency-Key` with a different reason is an idempotency conflict. Owner-scoped, exactly
like submission (amendment authorisation is ownership-gated — confirmed in
`docs/catch-recording-authorisation.md`, unlike completion's permission-gated model). Requires the
Entra authentication strategy, the `catch-record.amend` capability, an `If-Match` header, and accepts an optional
`Idempotency-Key`.

## Eligible source states

Both `SUBMITTED` and `COMPLETE` may return to `DRAFT` via edit-start (confirmed by the pre-existing
`canStartEdit` domain policy) — an already-`DRAFT` record (never-submitted or amended) is not eligible.

## In-place, never cloned

`applyEditStart` (the new atomic persistence primitive) `$set`s only four fields — `status: DRAFT`,
`hasUnsubmittedChanges: true`, `amendmentReason`, and audit metadata — and leaves everything else untouched:

- `id` and `catchRecordReference` are never regenerated.
- `numberOfSubmissions` and `artifacts[]` survive unchanged (preserving every prior submission's
  evidence).
- `completedAt`/`completedBy` are preserved, never cleared — editing after completion does not erase the
  record of that completion.
- `DRAFT_EDIT`/`AMENDED` are never persisted statuses; `Amended` remains a derived display state
  (`status === DRAFT && numberOfSubmissions > 0`).

## Response

Reuses the existing standard save response unchanged (`buildStandardSaveResponse`) — `hasUnsubmittedChanges`
and the preserved `numberOfSubmissions` are already present in its `progress` field, so no response-shape
extension was needed (unlike submission/completion, which added genuinely new facts).

## What Step 37 does not do

- Clone the Catch Record.
- Return `amendmentReason` in the standard save response (it is visible on the complete retrieval
  response, which returns the full catch record).
- Implement amendment saves or resubmission (Step 38 reuses the existing generic PATCH and submission
  endpoints for those).
