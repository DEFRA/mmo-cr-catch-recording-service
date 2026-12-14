/**
 * The one `catch-entries` MongoDB collection owner (Admin UI Support F-8.1, ADR 0003).
 *
 * `catch-entries` is a denormalised, derived read model: one document per (record, gear, catch) of the
 * latest submitted version of each record. It is never a source of truth - it is rebuilt on every
 * submission and by the rebuild script - and is never unwound at query time.
 */
export const CATCH_ENTRIES_COLLECTION = 'catch-entries'

/**
 * @param {import('mongodb').Db} db
 * @returns {import('mongodb').Collection}
 */
export function getCatchEntriesCollection(db) {
  return db.collection(CATCH_ENTRIES_COLLECTION)
}

/**
 * Creates the catch-entries indexes. Idempotent - safe on every server start.
 *
 * - The compound tripEndDate index carries the deterministic sort tail (reference, gear sequence, species
 *   name, `_id`), so the default list and its range filter need no in-memory sort.
 * - Each vocabulary index (`species`, `gear`, ports) is `key, name` so the cached distinct-value read is
 *   answered from the index alone.
 * - `recordId` serves record-id resolution and per-record replacement; `vessel.id` and `weightKg` serve
 *   their exact and range filters.
 *
 * @param {import('mongodb').Db} db
 */
export async function ensureCatchEntryIndexes(db) {
  const collection = getCatchEntriesCollection(db)

  await collection.createIndex({
    tripEndDate: -1,
    reference: 1,
    gearSequence: 1,
    'species.name': 1,
    _id: 1
  })
  await collection.createIndex({ recordId: 1 })
  await collection.createIndex({ 'vessel.id': 1 })
  await collection.createIndex({ 'species.faoCode': 1, 'species.name': 1 })
  await collection.createIndex({ 'gear.id': 1, 'gear.name': 1 })
  await collection.createIndex({
    'departurePort.code': 1,
    'departurePort.name': 1
  })
  await collection.createIndex({ 'returnPort.code': 1, 'returnPort.name': 1 })
  await collection.createIndex({ 'adminPort.code': 1, 'adminPort.name': 1 })
  await collection.createIndex({ weightKg: 1 })
}
