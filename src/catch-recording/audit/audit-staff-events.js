import {
  buildArtifactDownloadAuditEvent,
  buildDataExportAuditEvent
} from './audit-event.js'
import {
  enqueueAuditEvent,
  findAuditRecordContext,
  isAuditOutboxEnabled
} from '#/catch-recording/persistence/audit-outbox-persistence.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'

const LOG_JOURNEY = 'AUDIT'
const LOG_ENTITY = 'AUDIT-OUTBOX'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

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

    const enqueued = record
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
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      reference: record?.catchRecordReference ?? catchRecordId,
      fn: 'recordArtifactDownloadAudit',
      message: SUCCESS,
      data: { enqueued, submissionNumber, artifactType }
    })
    return enqueued
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      reference: catchRecordId,
      fn: 'recordArtifactDownloadAudit',
      message: FAILURE,
      error
    })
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

  try {
    const enqueued = await enqueueAuditEvent(
      db,
      buildDataExportAuditEvent({
        actor,
        exportKind,
        filters,
        rowCount,
        completed
      })
    )
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'recordDataExportAudit',
      message: SUCCESS,
      data: { enqueued, exportKind, rowCount, completed }
    })
    return enqueued
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'recordDataExportAudit',
      message: FAILURE,
      error
    })
    throw error
  }
}
