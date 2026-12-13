import { randomUUID } from 'node:crypto'

import {
  ADMIN_HISTORY_ACTIONS,
  renderAdminActionText,
  toAdminActor
} from '#/catch-recording/domain/history-presentation.js'

/**
 * The audit event contract sent to the User Profile Service (Admin UI Support PRD F-10.2) and the pure
 * builders for it. For a lifecycle event the payload is derived from the history document written in the
 * same operation - there is no second, hand-built definition (F-10.3, ADR 0004). Download and export events
 * have no history entry and are built here directly.
 *
 * Only identifiers, display names and bounded descriptive values are carried: no secrets, tokens, note text
 * or other free text beyond the amendment reason the history already holds.
 */

export const AUDIT_SOURCE_SERVICE = 'catch-recording'
export const AUDIT_RECORD_TYPE = 'trip'

export const AUDIT_ACTION_CODES = Object.freeze({
  ...ADMIN_HISTORY_ACTIONS,
  ARTIFACT_DOWNLOADED: 'TRIP_ARTIFACT_DOWNLOADED',
  DATA_EXPORTED: 'TRIP_DATA_EXPORTED'
})

/** History metadata keys, plus the channel, that are copied into the event `details`. */
const LIFECYCLE_DETAIL_KEYS = Object.freeze([
  'submissionNumber',
  'amendmentNumber',
  'reason'
])

/** @param {string} eventType a stored history `eventType` */
export function auditActionCodeForHistoryEvent(eventType) {
  return ADMIN_HISTORY_ACTIONS[eventType] ?? null
}

function toSubjectUser(record) {
  return {
    id: record.ownerUserId,
    displayName: record.createdBySnapshot?.displayName ?? null,
    vesselRole: record.createdBySnapshot?.vesselRole ?? null
  }
}

function toVessel(record) {
  return {
    id: record.vessel?.id ?? null,
    pln: record.vessel?.externalMarkSnapshot ?? null,
    name: record.vessel?.nameSnapshot ?? null
  }
}

function toRecordReference(record) {
  return {
    id: record.id,
    display: record.catchRecordReference ?? null
  }
}

function toLifecycleDetails(historyEvent) {
  const metadata = historyEvent.metadata ?? {}
  const details = {}

  for (const key of LIFECYCLE_DETAIL_KEYS) {
    if (metadata[key] !== undefined) {
      details[key] = metadata[key]
    }
  }
  if (historyEvent.channel !== undefined) {
    details.channel = historyEvent.channel
  }
  return details
}

/**
 * Builds the audit event for a lifecycle history event, or `null` when the history event type is not an
 * audited lifecycle action (for example a draft section save).
 *
 * @param {Object} input
 * @param {object} input.historyEvent the framework-neutral history event (`toHistoryEvent` output)
 * @param {object} input.record the catch record context: `id`, `catchRecordReference`, `ownerUserId`,
 *   `createdBySnapshot` and `vessel`
 * @returns {object|null}
 */
export function buildLifecycleAuditEvent({ historyEvent, record }) {
  const code = auditActionCodeForHistoryEvent(historyEvent.eventType)
  if (!code) {
    return null
  }

  return {
    eventId: historyEvent.id,
    occurredAt: historyEvent.timestamp,
    sourceService: AUDIT_SOURCE_SERVICE,
    recordType: AUDIT_RECORD_TYPE,
    recordReference: toRecordReference(record),
    action: { code, text: renderAdminActionText(historyEvent) },
    actor: toAdminActor(historyEvent.actor),
    subjectUser: toSubjectUser(record),
    vessel: toVessel(record),
    details: toLifecycleDetails(historyEvent)
  }
}

/**
 * The audit event for a staff download of a stored submission artifact (outbox-only).
 *
 * @param {Object} input
 * @param {object} input.record the catch record context (see {@link buildLifecycleAuditEvent})
 * @param {object} input.actor the staff actor
 * @param {number} input.submissionNumber
 * @param {string} input.artifactType `json` or `pdf`
 * @param {Date} [input.now]
 */
export function buildArtifactDownloadAuditEvent({
  record,
  actor,
  submissionNumber,
  artifactType,
  now = new Date()
}) {
  return {
    eventId: randomUUID(),
    occurredAt: now.toISOString(),
    sourceService: AUDIT_SOURCE_SERVICE,
    recordType: AUDIT_RECORD_TYPE,
    recordReference: toRecordReference(record),
    action: {
      code: AUDIT_ACTION_CODES.ARTIFACT_DOWNLOADED,
      text: `Submission ${submissionNumber} ${artifactType.toUpperCase()} downloaded`
    },
    actor: toAdminActor(actor),
    subjectUser: toSubjectUser(record),
    vessel: toVessel(record),
    details: { submissionNumber, artifactType }
  }
}

/**
 * The audit event for a staff CSV export (outbox-only). It names the filters used, the number of rows
 * that left the service and whether the file was fully delivered.
 *
 * @param {Object} input
 * @param {object} input.actor the staff actor
 * @param {string} input.exportKind
 * @param {object} input.filters the supplied (defined) filters
 * @param {number} input.rowCount
 * @param {boolean} input.completed
 * @param {Date} [input.now]
 */
export function buildDataExportAuditEvent({
  actor,
  exportKind,
  filters,
  rowCount,
  completed,
  now = new Date()
}) {
  return {
    eventId: randomUUID(),
    occurredAt: now.toISOString(),
    sourceService: AUDIT_SOURCE_SERVICE,
    recordType: AUDIT_RECORD_TYPE,
    recordReference: null,
    action: {
      code: AUDIT_ACTION_CODES.DATA_EXPORTED,
      text: `Exported ${rowCount} ${exportKind} row${rowCount === 1 ? '' : 's'}`
    },
    actor: toAdminActor(actor),
    subjectUser: null,
    vessel: null,
    details: { exportKind, filters, rowCount, completed }
  }
}
