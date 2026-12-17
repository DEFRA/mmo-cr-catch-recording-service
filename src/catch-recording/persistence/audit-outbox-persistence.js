import { getCatchRecordCollection } from './catch-record-collection.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import {
  AUDIT_OUTBOX_STATUS,
  getAuditOutboxCollection
} from './audit-outbox-collection.js'
import { toHistoryEvent } from './catch-history-mapper.js'
import { buildLifecycleAuditEvent } from '#/catch-recording/audit/audit-event.js'

const LOG_JOURNEY = 'AUDIT'
const LOG_ENTITY = 'AUDIT-OUTBOX'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

export {
  ensureAuditOutboxIndexes,
  AUDIT_OUTBOX_STATUS
} from './audit-outbox-collection.js'

/**
 * `AuditOutboxPersistence`: the transactional audit outbox (Admin UI Support F-10, ADR 0004).
 *
 * Emission is switched by `AUDIT_OUTBOX_ENABLED` through {@link configureAuditOutbox}, called once at
 * start-up; while disabled (the default) no outbox document is ever written. Enqueueing never throws: an
 * audit failure must not fail or delay the catch operation, so a failed write is logged and counted instead.
 */

const DUPLICATE_KEY_ERROR_CODE = 11000

const state = { enabled: false, logger: null }

/**
 * @param {{ enabled?: boolean, logger?: { error: Function }|null }} options
 */
export function configureAuditOutbox({ enabled = false, logger = null } = {}) {
  state.enabled = enabled === true
  state.logger = logger
}

export function isAuditOutboxEnabled() {
  return state.enabled
}

function recordReferenceOf(event) {
  return event?.recordReference?.display ?? event?.recordReference?.id
}

function reportEnqueueFailure(error, event) {
  if (!state.logger) {
    return
  }
  logError({
    journey: LOG_JOURNEY,
    entity: LOG_ENTITY,
    reference: recordReferenceOf(event),
    fn: 'reportEnqueueFailure',
    message: 'ENQUEUE-FAILED',
    data: { eventId: event?.eventId },
    error,
    logger: state.logger
  })
}

function toOutboxDocument(event, now) {
  return {
    eventId: event.eventId,
    recordId: event.recordReference?.id ?? null,
    payload: event,
    status: AUDIT_OUTBOX_STATUS.PENDING,
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now
  }
}

/**
 * Writes one audit event to the outbox. Idempotent on `eventId`: a duplicate is a success. Never throws.
 *
 * @param {import('mongodb').Db} db
 * @param {object} event a complete audit event (F-10.2)
 * @param {Date} [now]
 * @returns {Promise<boolean>} whether the event is in the outbox
 */
export async function enqueueAuditEvent(db, event, now = new Date()) {
  if (!state.enabled) {
    return false
  }

  try {
    await getAuditOutboxCollection(db).insertOne(toOutboxDocument(event, now))
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      reference: recordReferenceOf(event),
      fn: 'enqueueAuditEvent',
      message: SUCCESS,
      data: { eventId: event?.eventId }
    })
    return true
  } catch (error) {
    if (error?.code === DUPLICATE_KEY_ERROR_CODE) {
      return true
    }
    reportEnqueueFailure(error, event)
    return false
  }
}

const AUDIT_RECORD_PROJECTION = Object.freeze({
  catchRecordReference: 1,
  ownerUserId: 1,
  createdBySnapshot: 1,
  'vessel.id': 1,
  'vessel.externalMarkSnapshot': 1,
  'vessel.nameSnapshot': 1
})

/**
 * The record fields an audit event describes, read with an explicit projection.
 *
 * @param {import('mongodb').Db} db
 * @param {string} catchRecordId
 * @returns {Promise<object|null>}
 */
export async function findAuditRecordContext(db, catchRecordId) {
  const document = await getCatchRecordCollection(db).findOne(
    { _id: catchRecordId },
    { projection: AUDIT_RECORD_PROJECTION }
  )

  return document ? { ...document, id: document._id } : null
}

/**
 * Derives the audit event of a just-written history document and enqueues it, using the history document's
 * own id as the `eventId` so the history entry and its outbox entry always describe the same event
 * (AC-10.3) and a repeated enqueue is a no-op. Called before the history insert so a crash can leave an
 * outbox entry without its history entry (the action did happen) but never the reverse. Never throws.
 *
 * @param {import('mongodb').Db} db
 * @param {object} historyDocument the history document, with its `_id` already allocated
 * @returns {Promise<boolean>} whether an audit event is in the outbox
 */
export async function enqueueLifecycleAuditEvent(db, historyDocument) {
  if (!state.enabled) {
    return false
  }

  try {
    const historyEvent = toHistoryEvent(historyDocument)
    const record = await findAuditRecordContext(db, historyEvent.catchRecordId)
    const event = record && buildLifecycleAuditEvent({ historyEvent, record })

    return event ? await enqueueAuditEvent(db, event) : false
  } catch (error) {
    reportEnqueueFailure(error, {
      eventId: historyDocument?._id?.toString?.(),
      recordReference: { id: historyDocument?.catchRecordId }
    })
    return false
  }
}

/**
 * The pending entries that are due, oldest first.
 *
 * @param {import('mongodb').Db} db
 * @param {{ now: Date, limit: number }} params
 * @returns {Promise<Array<{ eventId: string, payload: object, attempts: number }>>}
 */
export async function listDueAuditEvents(db, { now, limit }) {
  try {
    const due = await getAuditOutboxCollection(db)
      .find(
        {
          status: AUDIT_OUTBOX_STATUS.PENDING,
          nextAttemptAt: { $lte: now }
        },
        { projection: { eventId: 1, payload: 1, attempts: 1 } }
      )
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit)
      .toArray()
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'listDueAuditEvents',
      message: SUCCESS,
      data: { limit, count: due.length }
    })
    return due
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'listDueAuditEvents',
      message: FAILURE,
      data: { limit },
      error
    })
    throw error
  }
}

/**
 * @param {import('mongodb').Db} db
 * @param {{ eventIds: string[], now: Date }} params
 */
export async function markAuditEventsDelivered(db, { eventIds, now }) {
  if (eventIds.length === 0) {
    return
  }

  try {
    await getAuditOutboxCollection(db).updateMany(
      { eventId: { $in: eventIds }, status: AUDIT_OUTBOX_STATUS.PENDING },
      { $set: { status: AUDIT_OUTBOX_STATUS.DELIVERED, deliveredAt: now } }
    )
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'markAuditEventsDelivered',
      message: SUCCESS,
      data: { count: eventIds.length }
    })
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'markAuditEventsDelivered',
      message: FAILURE,
      data: { count: eventIds.length },
      error
    })
    throw error
  }
}

/**
 * Counts one failed attempt and schedules the next one.
 *
 * @param {import('mongodb').Db} db
 * @param {{ eventId: string, nextAttemptAt: Date, errorCode: string }} params
 */
export async function scheduleAuditEventRetry(
  db,
  { eventId, nextAttemptAt, errorCode }
) {
  try {
    await getAuditOutboxCollection(db).updateOne(
      { eventId, status: AUDIT_OUTBOX_STATUS.PENDING },
      {
        $inc: { attempts: 1 },
        $set: { nextAttemptAt, lastErrorCode: errorCode }
      }
    )
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'scheduleAuditEventRetry',
      message: SUCCESS,
      data: { eventId, errorCode }
    })
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'scheduleAuditEventRetry',
      message: FAILURE,
      data: { eventId },
      error
    })
    throw error
  }
}

/**
 * The outbox depth and the age of its oldest undelivered entry, for monitoring and alerting.
 *
 * @param {import('mongodb').Db} db
 * @param {Date} now
 * @returns {Promise<{ pendingCount: number, oldestPendingAgeSeconds: number }>}
 */
export async function readAuditOutboxStats(db, now) {
  const collection = getAuditOutboxCollection(db)
  const filter = { status: AUDIT_OUTBOX_STATUS.PENDING }

  try {
    const [pendingCount, oldest] = await Promise.all([
      collection.countDocuments(filter),
      collection.findOne(filter, {
        sort: { createdAt: 1 },
        projection: { createdAt: 1 }
      })
    ])

    const stats = {
      pendingCount,
      oldestPendingAgeSeconds: oldest
        ? Math.max(0, Math.floor((now - oldest.createdAt) / 1000))
        : 0
    }
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'readAuditOutboxStats',
      message: SUCCESS,
      data: stats
    })
    return stats
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'readAuditOutboxStats',
      message: FAILURE,
      error
    })
    throw error
  }
}
