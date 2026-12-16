/**
 * The one `audit-outbox` MongoDB collection owner (Admin UI Support F-10, ADR 0004).
 *
 * Each document is `{ eventId, recordId, payload, status, attempts, nextAttemptAt, createdAt }`, plus
 * `deliveredAt` and `lastErrorCode` once delivered or failed. `status` is `PENDING` until the relay has
 * delivered the event and `DELIVERED` afterwards.
 */
export const AUDIT_OUTBOX_COLLECTION = 'audit-outbox'

/** Delivered entries are removed by a TTL index this many seconds after delivery (PRD Appendix C: 7 days). */
const DELIVERED_RETENTION_DAYS = 7
export const AUDIT_OUTBOX_DELIVERED_RETENTION_SECONDS =
  DELIVERED_RETENTION_DAYS * 24 * 60 * 60

export const AUDIT_OUTBOX_STATUS = Object.freeze({
  PENDING: 'PENDING',
  DELIVERED: 'DELIVERED'
})

/**
 * @param {import('mongodb').Db} db
 * @returns {import('mongodb').Collection}
 */
export function getAuditOutboxCollection(db) {
  return db.collection(AUDIT_OUTBOX_COLLECTION)
}

/**
 * Creates the outbox indexes. Idempotent - safe on every server start. The unique `eventId` index is what
 * makes enqueueing idempotent; the `{ status, nextAttemptAt }` index backs the relay's due-entries read; the
 * TTL index only ever matches delivered entries, because only they carry `deliveredAt`.
 *
 * @param {import('mongodb').Db} db
 */
export async function ensureAuditOutboxIndexes(db) {
  const collection = getAuditOutboxCollection(db)

  await collection.createIndex({ eventId: 1 }, { unique: true }, {})
  await collection.createIndex({ status: 1, nextAttemptAt: 1 }, {}, {})
  await collection.createIndex(
    { deliveredAt: 1 },
    { expireAfterSeconds: AUDIT_OUTBOX_DELIVERED_RETENTION_SECONDS },
    {}
  )
}
