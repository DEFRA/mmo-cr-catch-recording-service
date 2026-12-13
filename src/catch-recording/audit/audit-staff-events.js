import {
  buildArtifactDownloadAuditEvent,
  buildDataExportAuditEvent
} from './audit-event.js'
import {
  enqueueAuditEvent,
  findAuditRecordContext,
  isAuditOutboxEnabled
} from '#/catch-recording/persistence/audit-outbox-persistence.js'

/**
 * Enqueues the audit events that have no history entry: a staff artifact download and a staff CSV export
 * (Admin UI Support F-10.1). Both are no-ops while the outbox is disabled and never throw - an audit
 * failure must not fail the download or the export that has already been served.
 */

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string} input.catchRecordId
 * @param {{ kind: string, id: string, displayName?: string|null, role?: string|null }} input.actor
 * @param {number} input.submissionNumber
 * @param {string} input.artifactType the public `json` or `pdf` segment
 * @returns {Promise<boolean>} whether the event is in the outbox
 */
export async function recordArtifactDownloadAudit({
  db,
  catchRecordId,
  actor,
  submissionNumber,
  artifactType
}) {
  if (!isAuditOutboxEnabled()) {
    return false
  }

  try {
    const record = await findAuditRecordContext(db, catchRecordId)

    return record
      ? await enqueueAuditEvent(
          db,
          buildArtifactDownloadAuditEvent({
            record,
            actor,
            submissionNumber,
            artifactType
          })
        )
      : false
  } catch {
    return false
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ kind: string, id: string, displayName?: string|null, role?: string|null }} input.actor
 * @param {string} input.exportKind
 * @param {object} input.filters the supplied filters
 * @param {number} input.rowCount
 * @param {boolean} input.completed
 * @returns {Promise<boolean>} whether the event is in the outbox
 */
export async function recordDataExportAudit({
  db,
  actor,
  exportKind,
  filters,
  rowCount,
  completed
}) {
  if (!isAuditOutboxEnabled()) {
    return false
  }

  return enqueueAuditEvent(
    db,
    buildDataExportAuditEvent({
      actor,
      exportKind,
      filters,
      rowCount,
      completed
    })
  )
}
