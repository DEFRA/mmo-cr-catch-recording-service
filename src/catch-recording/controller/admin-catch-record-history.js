import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import { findSubmittedCatchRecordByReference } from '#/catch-recording/persistence/catch-admin-persistence.js'
import { listCatchHistoryPageForAdmin } from '#/catch-recording/persistence/catch-history-persistence.js'
import {
  ADMIN_HISTORY_ACTIONS,
  ADMIN_VISIBLE_HISTORY_EVENT_TYPES,
  renderAdminActionText,
  toAdminActor
} from '#/catch-recording/domain/history-presentation.js'

/**
 * The staff trip-history use case (Admin UI Support F-6.3). The existing history collection is the only
 * source; stored event types are mapped to staff action codes here, never renamed. Draft-editing events
 * are filtered out in the query itself.
 */

const HISTORY_DETAIL_FIELDS = Object.freeze([
  'amendmentNumber',
  'reason',
  'submissionNumber'
])

function toAdminHistoryItem(event) {
  const details = {}
  for (const field of HISTORY_DETAIL_FIELDS) {
    if (event.metadata && Object.hasOwn(event.metadata, field)) {
      details[field] = event.metadata[field]
    }
  }
  const channel = event.channel ?? event.metadata?.channel
  if (channel) {
    details.channel = channel
  }

  return {
    occurredAt: event.timestamp,
    action: {
      code: ADMIN_HISTORY_ACTIONS[event.eventType],
      text: renderAdminActionText({ ...event, channel })
    },
    actor: toAdminActor(event.actor),
    details
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string} input.reference
 * @param {number} input.page
 * @param {number} input.pageSize
 * @returns {Promise<object>} `{ items, page, pageSize, totalItems, totalPages }`, newest first
 * @throws {ApplicationError} `CATCH_RECORD_NOT_FOUND` for an unknown or never-submitted record
 */
export async function getAdminCatchRecordHistory({
  db,
  reference,
  page,
  pageSize
}) {
  try {
    const catchRecord = await findSubmittedCatchRecordByReference(db, {
      reference
    })
    if (!catchRecord) {
      throw new ApplicationError({
        category: 'RESOURCE_NOT_FOUND',
        code: 'CATCH_RECORD_NOT_FOUND',
        message: 'The requested catch record could not be found.'
      })
    }

    const { events, totalItems } = await listCatchHistoryPageForAdmin(db, {
      catchRecordId: catchRecord.id,
      includeEventTypes: ADMIN_VISIBLE_HISTORY_EVENT_TYPES,
      page,
      pageSize
    })

    logDebug({
      journey: 'ADMIN-VIEW',
      reference,
      entity: 'CATCH-HISTORY',
      fn: 'getAdminCatchRecordHistory',
      message: 'SUCCESS',
      data: { page, pageSize, totalItems }
    })

    return {
      items: events.map(toAdminHistoryItem),
      page,
      pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / pageSize)
    }
  } catch (error) {
    logError({
      journey: 'ADMIN-VIEW',
      reference,
      entity: 'CATCH-HISTORY',
      fn: 'getAdminCatchRecordHistory',
      message: 'FAILURE',
      error
    })
    throw error
  }
}
