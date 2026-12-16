import { syncCatchEntriesForRecord } from '#/catch-recording/persistence/catch-entries-persistence.js'
import { buildCatchEntries } from './catch-entry-builder.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'

/**
 * Brings one record's `catch-entries` in step with a submitted version (Admin UI Support F-8.1, C.5).
 *
 * The read model is derived data, so a failure here must never undo or fail the submission that already
 * committed: it is logged with the record id and reported to the caller as `false`. The rebuild script
 * (`--record`) repairs a record whose refresh failed; until then its entries show the previous version.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string} input.recordId
 * @param {string} input.reference
 * @param {object} input.snapshot the committed submission's stored snapshot
 * @param {{ error: Function }} [input.logger]
 * @returns {Promise<boolean>} whether the entries were refreshed
 */
export async function refreshCatchEntries({
  db,
  recordId,
  reference,
  snapshot,
  logger
}) {
  try {
    const entries = buildCatchEntries({ recordId, reference, snapshot })
    await syncCatchEntriesForRecord(db, { recordId, entries })
    logDebug({
      journey: 'CATCH-SUBMISSION',
      reference: reference ?? recordId,
      entity: 'CATCH-ENTRIES',
      fn: 'refreshCatchEntries',
      message: 'SUCCESS',
      data: { entryCount: entries.length },
      logger
    })
    return true
  } catch (error) {
    logError({
      journey: 'CATCH-SUBMISSION',
      reference: reference ?? recordId,
      entity: 'CATCH-ENTRIES',
      fn: 'refreshCatchEntries',
      message: 'FAILURE',
      logger,
      error
    })
    logger?.error(
      { err: error, catchRecordId: recordId },
      'Catch entry read model refresh failed; the submission is unaffected and the record needs a rebuild'
    )
    return false
  }
}
