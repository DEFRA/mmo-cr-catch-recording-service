# 4. Extend catch-record-history as the single source of truth and derive audit events via an outbox

Date: 2026-12-13

## Status

Proposed (set to Accepted when merged)

Approval gate: acceptance requires human architecture approval, recorded by approval and merge of the pull
request that introduces this ADR.

## Context

The portal needs a per-trip history and the User Profile Service needs lifecycle events for the central audit
log. Defining the event twice (history and audit) risks divergence. Delivery to another service must never
fail or delay a catch operation.

## Decision

The existing `catch-record-history` collection remains the single source of truth. Its schema is extended
(sequence, actor snapshot, channel, extended metadata). Admin action codes/text are produced by a read-layer
mapping; stored `eventType` values are not renamed.

For lifecycle events the audit payload is built from the history document written in the same operation and
stored in a transactional `audit-outbox` collection; a relay worker (leader lock via the existing
`mongo-locks` helper) delivers to the User Profile Service with retry/backoff, idempotent on `eventId`.
Download/export events go to the outbox only. Emission is switched by `AUDIT_OUTBOX_ENABLED`.

## Consequences

### Positive

- One definition of an event; fisher-facing history contract unchanged; no coupling of catch operations to the
  audit service's availability.

### Negative / Trade-offs

- Eventual consistency (≤ 60 s normally); a relay and an outbox to operate and monitor (metrics and alert on
  oldest undelivered event > 15 minutes).

### Compliance & Governance

- DEFRA logging/protective-monitoring standards (events to the SOC-facing audit log). None — fully compliant.

## Implementation notes (Step 11)

- **No shared transaction.** The decision called for the outbox entry to be written in the same transaction as the
  history entry. This service uses no MongoDB transactions anywhere and its integration-test MongoDB is a
  standalone server, so the outbox entry is instead inserted **immediately before** the history entry, with the
  history document's pre-allocated `_id` as the `eventId`. A crash between the two writes can leave an audit event
  with no history entry (the action did happen), never a history entry without its audit event. The residual
  window - the record state change committed but the process dying before either write - already exists for the
  history entry itself. Revisit if the platform moves to a replica-set transaction pattern.
- **Outbox failures never block the operation.** A failed outbox write is logged (`audit-outbox-enqueue-failed`) and
  the catch operation continues; this is a deliberate availability-over-completeness choice.
- **`207` response shape assumed.** The relay reads `{ results: [{ eventId, status }] }`, treating `accepted` and
  `duplicate` as delivered; the User Profile Service contract must confirm this before the flag is enabled.
- **Poison events** are retried forever with capped backoff and surface through the oldest-pending alert; there is no
  dead-letter state.
