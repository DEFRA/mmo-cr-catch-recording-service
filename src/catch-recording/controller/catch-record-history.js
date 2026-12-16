import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { deriveDisplayStatus } from '#/catch-recording/domain/display-status.js'
import { findCatchRecordByIdForOwner } from '#/catch-recording/persistence/catch-persistence.js'
import { toFisherActor } from '#/catch-recording/domain/history-presentation.js'
import {
  CATCH_HISTORY_EVENT_TYPES,
  listCatchHistoryEventsForOwner,
  listCatchHistoryPageForOwner
} from '#/catch-recording/persistence/catch-history-persistence.js'

/**
 * Step 31: the `CatchQuery` combined lifecycle-and-audit-history use case (`GET
 * /v1/catch-records/{catchRecordId}/history`).
 *
 * Framework-neutral: never imports Hapi, Boom, or the MongoDB driver — the only persistence access is
 * through `CatchPersistence`'s existing owner-scoped `findCatchRecordByIdForOwner` (current state) and
 * `listCatchHistoryEventsForOwner` (the Step 10 append-only history, already deterministically ordered
 * oldest-first). Read-only: never mutates the record or its history, never appends a further history
 * event for this read.
 */

/** The approved, minimal two-field metadata allow-list already enforced at the history-persistence
 * boundary (`catch-history-event.js`) - this module only decides *whether* to surface each field on a
 * given event item, never invents a third. */
const OPTIONAL_METADATA_FIELDS = Object.freeze(['section', 'submissionNumber'])

/** Events recorded for the staff timeline only: the fisher history never shows them, so its contract is
 * unchanged. */
const FISHER_HIDDEN_EVENT_TYPES = Object.freeze([
  CATCH_HISTORY_EVENT_TYPES.COMPLETED,
  CATCH_HISTORY_EVENT_TYPES.NOTE_ADDED
])

function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

/**
 * Maps one stored, already-safe framework-neutral history event (from `listCatchHistoryEventsForOwner`)
 * to its public representation. The public `eventType` is the existing stable internal value, exposed
 * as-is (no translation table - mirrors the repository's existing convention of exposing persisted
 * lifecycle `status` directly). `section`/`submissionNumber` are included only when the stored event
 * actually carries that metadata field - never a placeholder `null`.
 *
 * @param {object} event
 * @returns {Readonly<object>}
 */
function buildPublicHistoryEvent(event) {
  const publicEvent = {
    id: event.id,
    eventType: event.eventType,
    timestamp: event.timestamp,
    actor: toFisherActor(event)
  }

  for (const field of OPTIONAL_METADATA_FIELDS) {
    if (event.metadata && Object.hasOwn(event.metadata, field)) {
      publicEvent[field] = event.metadata[field]
    }
  }

  return Object.freeze(publicEvent)
}

/**
 * The legacy `limit` form is unchanged; the paginated form (`page`/`pageSize`) adds `pagination` and keeps
 * the same oldest-first order.
 */
async function readEvents(
  db,
  { catchRecordId, ownerUserId, limit, page, pageSize }
) {
  if (page === undefined) {
    return {
      events: await listCatchHistoryEventsForOwner(db, {
        catchRecordId,
        ownerUserId,
        limit,
        excludeEventTypes: FISHER_HIDDEN_EVENT_TYPES
      })
    }
  }

  const { events, totalItems } = await listCatchHistoryPageForOwner(db, {
    catchRecordId,
    ownerUserId,
    excludeEventTypes: FISHER_HIDDEN_EVENT_TYPES,
    page,
    pageSize
  })
  return {
    events,
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / pageSize)
    }
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ userId: string }} input.authenticationContext
 * @param {string} input.catchRecordId
 * @param {number} [input.limit] the already Joi-validated, bounded event-page size (legacy form)
 * @param {number} [input.page] the 1-based page; with `pageSize` it selects the paginated form (F-6.4)
 * @param {number} [input.pageSize] the page size for the paginated form
 * @returns {Promise<Readonly<object>>} the approved combined lifecycle-and-history response
 * @throws {ApplicationError} `RESOURCE_NOT_FOUND` when the record does not exist for this owner
 */
export async function getCatchRecordHistory({
  db,
  authenticationContext,
  catchRecordId,
  limit,
  page,
  pageSize
}) {
  try {
    const ownerUserId = authenticationContext?.userId

    const catchRecord = await findCatchRecordByIdForOwner(db, {
      id: catchRecordId,
      ownerUserId
    })

    if (!catchRecord) {
      throw catchRecordNotFoundError()
    }

    const { events, pagination } = await readEvents(db, {
      catchRecordId,
      ownerUserId,
      limit,
      page,
      pageSize
    })

    const response = Object.freeze({
      catchRecordId: catchRecord.id,
      status: catchRecord.status,
      displayStatus: deriveDisplayStatus(catchRecord),
      version: catchRecord.version,
      hasUnsubmittedChanges: catchRecord.hasUnsubmittedChanges,
      numberOfSubmissions: catchRecord.numberOfSubmissions,
      events: Object.freeze(events.map(buildPublicHistoryEvent)),
      ...(pagination ? { pagination } : {})
    })

    logDebug({
      journey: 'CATCH-RETRIEVAL',
      reference: catchRecord.catchRecordReference ?? catchRecordId,
      entity: 'CATCH-HISTORY',
      fn: 'getCatchRecordHistory',
      message: 'SUCCESS',
      data: { id: catchRecordId, eventCount: events.length }
    })

    return response
  } catch (error) {
    logError({
      journey: 'CATCH-RETRIEVAL',
      reference: catchRecordId,
      entity: 'CATCH-HISTORY',
      fn: 'getCatchRecordHistory',
      message: 'FAILURE',
      error
    })
    throw error
  }
}
