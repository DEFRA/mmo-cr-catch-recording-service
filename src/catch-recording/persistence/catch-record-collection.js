/**
 * The one Catch Record MongoDB collection owner.
 *
 * Collection names are source-level constants owned by the module that introduces them, not convict
 * configuration (`docs/configuration-decisions.md`). `'catch-records'` is taken directly from the
 * approved resource naming already used throughout
 * `design/plans/catch-recording-service-implementation-phases-plan.md`
 * (`POST /v1/catch-records`, `GET /v1/catch-records/{id}`, ...), matching the existing plugin's
 * kebab-case collection-naming convention (`'mongo-locks'`, `'example-data'` in
 * `src/plugins/mongodb.js`).
 */
/** The four multikey trigram arrays written at submission (see `admin-search-text.js`). */
export const ADMIN_SEARCH_TRIGRAM_FIELDS = Object.freeze([
  'searchTrigrams',
  'vesselSearchTrigrams',
  'creatorSearchTrigrams',
  'adminPortSearchTrigrams'
])

export const CATCH_RECORD_COLLECTION = 'catch-records'

/**
 * Returns the Catch Record collection from the supplied database handle. The only place in the
 * repository that may resolve this collection name.
 *
 * @param {import('mongodb').Db} db
 * @returns {import('mongodb').Collection}
 */
export function getCatchRecordCollection(db) {
  return db.collection(CATCH_RECORD_COLLECTION)
}

/**
 * Creates the Catch Record indexes required by the approved Step 09 access patterns. Idempotent — safe
 * to call on every server start (mirrors the existing `createIndexes` pattern in
 * `src/plugins/mongodb.js`).
 *
 * Indexes:
 * - `_id` (MongoDB's automatic unique index) enforces the unique canonical internal ID and backs
 *   owner-scoped retrieval and the audit-metadata update primitive. Not created manually here — doing
 *   so would be redundant.
 * - `{ catchRecordReference: 1 }` unique — enforces the unique friendly reference and backs trusted
 *   internal reference retrieval.
 * - `{ ownerUserId: 1, createdAt: -1, _id: 1 }` — backs the owner-scoped bounded/deterministic list
 *   primitive (exact filter + sort + tie-breaker shape), avoiding an in-memory sort.
 *
 * No text, wildcard, TTL, history, idempotency, submission-operation, migration, or cache-related index
 * is created, and no index exists for a query shape Step 09 does not implement.
 *
 * @param {import('mongodb').Db} db
 */
export async function ensureCatchRecordIndexes(db) {
  const collection = getCatchRecordCollection(db)

  await collection.createIndex(
    { catchRecordReference: 1 },
    { unique: true },
    {}
  )
  await collection.createIndex({ ownerUserId: 1, createdAt: -1, _id: 1 })

  // Admin UI Support (additive): the staff list sorts and filters by trip end date, so every index ends in
  // `trip.dateEnded` (descending) and the default list is covered without an in-memory sort. Each ends in
  // `catchRecordReference`, the deterministic tie-breaker of every admin sort, so a page is stable and
  // index-ordered. `numberOfSubmissions >= 1` (submitted at least once) is a range, so the structured
  // indexes below carry the equality fields first.
  await collection.createIndex({
    'trip.dateEnded': -1,
    catchRecordReference: 1
  })
  await collection.createIndex({
    numberOfSubmissions: 1,
    'trip.dateEnded': -1,
    catchRecordReference: 1
  })
  await collection.createIndex({
    lateSubmission: 1,
    numberOfSubmissions: 1,
    'trip.dateEnded': -1,
    catchRecordReference: 1
  })
  await collection.createIndex({
    'vessel.id': 1,
    'trip.dateEnded': -1,
    catchRecordReference: 1
  })
  await collection.createIndex({
    'createdBySnapshot.userId': 1,
    'trip.dateEnded': -1,
    catchRecordReference: 1
  })
  await collection.createIndex({
    channel: 1,
    'trip.dateEnded': -1,
    catchRecordReference: 1
  })

  // Multikey trigram indexes backing index-assisted contains search (F-3.6): no regex collection scan.
  for (const field of ADMIN_SEARCH_TRIGRAM_FIELDS) {
    await collection.createIndex({ [field]: 1 })
  }
}
