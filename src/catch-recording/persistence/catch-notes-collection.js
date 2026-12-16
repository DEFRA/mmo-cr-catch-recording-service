/**
 * The one `catch-record-notes` MongoDB collection owner (Admin UI Support F-7.1).
 *
 * Staff trip notes live in their own collection - never in the catch record, its submissions or its
 * artifacts - so no fisher-facing read can ever return one.
 */
export const CATCH_NOTES_COLLECTION = 'catch-record-notes'

/**
 * @param {import('mongodb').Db} db
 * @returns {import('mongodb').Collection}
 */
export function getCatchNotesCollection(db) {
  return db.collection(CATCH_NOTES_COLLECTION)
}

/**
 * Creates the notes indexes. Idempotent - safe on every server start. The unique
 * `{ catchRecordId, sequence }` index is the guarantee that a per-record note number is never duplicated
 * and serves the newest-first page read.
 *
 * @param {import('mongodb').Db} db
 */
export async function ensureCatchNoteIndexes(db) {
  await getCatchNotesCollection(db).createIndex(
    { catchRecordId: 1, sequence: -1 },
    { unique: true },
    {}
  )
}
