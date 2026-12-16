import { ObjectId } from 'mongodb'

import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'

import { getCatchRecordCollection } from './catch-record-collection.js'
import { getCatchHistoryCollection } from './catch-history-collection.js'
import { toHistoryDocument, toHistoryEvent } from './catch-history-mapper.js'
import { validateHistoryEventInput } from './catch-history-event.js'
import {
  enqueueLifecycleAuditEvent,
  isAuditOutboxEnabled
} from './audit-outbox-persistence.js'
import { assertPlainString, assertSafeListLimit } from './persistence-guards.js'
import {
  malformedHistoryDocumentError,
  unexpectedHistoryPersistenceError
} from './catch-history-errors.js'

const LOG_JOURNEY = 'PERSISTENCE'
const LOG_ENTITY = 'CATCH-HISTORY'
const FAILURE = 'FAILURE'
const SUCCESS = 'SUCCESS'

export {
  ensureCatchHistoryIndexes,
  CATCH_HISTORY_COLLECTION
} from './catch-history-collection.js'
export { CATCH_HISTORY_EVENT_TYPES } from './catch-history-event.js'

/**
 * The Catch Record history capability of `CatchPersistence` — one simple, append-only Catch Record
 * history mechanism.
 *
 * Public API is deliberately minimal: `appendCatchHistoryEvent` (insert only) and
 * `listCatchHistoryEventsForOwner` (owner-safe, bounded, deterministically ordered read). No update,
 * replace, upsert, or delete capability is exposed anywhere in this module — see
 * `architecture-boundary.test.js`'s exported-name check.
 *
 * Does not implement: event sourcing, a generic audit framework, public HTTP endpoints, the business
 * decision to emit an event, lifecycle/section-save/submission orchestration, optimistic concurrency, or
 * idempotency (Steps 11-12 and beyond). See `docs/catch-recording-persistence.md` for the full contract.
 */

/** Persistence-owned technical safety ceiling for `listCatchHistoryEventsForOwner` (see the Step 10
 * plan's "Owner-safe query operation" decision). Not a business page size — no approved default/page-size
 * value exists yet. Callers must always supply an explicit `limit`. */
export const MAX_HISTORY_LIST_LIMIT = 100

function mapStoredDocument(document) {
  try {
    return toHistoryEvent(document)
  } catch (cause) {
    throw malformedHistoryDocumentError(cause)
  }
}

/**
 * Atomically allocates the next lifecycle-history sequence number for a record: a single `$inc` of
 * `historySequence` on the catch record, which deliberately does not touch `version` (so it can never
 * cause an optimistic-concurrency conflict). Numbers are strictly increasing per record; a failed insert
 * after allocation leaves a gap, never a duplicate. Returns `undefined` when the record does not exist.
 *
 * @param {import('mongodb').Db} db
 * @param {string} catchRecordId
 * @returns {Promise<number|undefined>}
 */
async function allocateHistorySequence(db, catchRecordId) {
  const record = await getCatchRecordCollection(db).findOneAndUpdate(
    { _id: catchRecordId },
    { $inc: { historySequence: 1 } },
    { returnDocument: 'after', projection: { historySequence: 1 } }
  )

  return Number.isInteger(record?.historySequence)
    ? record.historySequence
    : undefined
}

/**
 * Appends exactly one Catch Record history event. When `AUDIT_OUTBOX_ENABLED` is on, the matching audit
 * outbox entry is written in the same operation (ADR 0004). Insert-only — never updates, replaces, or
 * deletes an existing event. Accepts an input already supplied by a later trusted application operation (the
 * business decision to emit the event, and the trusted timestamp/actor it carries, are not made here).
 * Does not mutate `input`.
 *
 * @param {import('mongodb').Db} db
 * @param {{
 *   catchRecordId: string,
 *   ownerUserId: string,
 *   eventType: string,
 *   timestamp: string,
 *   actorUserId: string,
 *   actor?: object,
 *   channel?: string,
 *   metadata?: object
 * }} input
 * @returns {Promise<object>} An independent framework-neutral copy of the appended event, including its
 *   server-generated `id`.
 */
export async function appendCatchHistoryEvent(db, input) {
  const event = validateHistoryEventInput(input)
  const collection = getCatchHistoryCollection(db)

  let insertedId
  let document
  try {
    const sequence = await allocateHistorySequence(db, event.catchRecordId)
    document = toHistoryDocument({
      ...event,
      ...(sequence === undefined ? {} : { sequence })
    })
    if (isAuditOutboxEnabled()) {
      // The audit event is derived from this very document and enqueued first, under the same id, so a
      // history entry never exists without its audit event (it never throws: see enqueueLifecycleAuditEvent)
      document._id = new ObjectId()
      await enqueueLifecycleAuditEvent(db, document)
    }
    const result = await collection.insertOne(document)
    insertedId = result.insertedId
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      reference: event.catchRecordId,
      entity: LOG_ENTITY,
      fn: 'appendCatchHistoryEvent',
      message: FAILURE,
      data: { eventType: event.eventType },
      error
    })
    throw unexpectedHistoryPersistenceError(error)
  }

  const appended = mapStoredDocument({ ...document, _id: insertedId })
  logDebug({
    journey: LOG_JOURNEY,
    reference: event.catchRecordId,
    entity: LOG_ENTITY,
    fn: 'appendCatchHistoryEvent',
    message: SUCCESS,
    data: { eventType: event.eventType }
  })
  return appended
}

/**
 * Owner-safe, bounded, deterministically ordered retrieval of a Catch Record's history. Ownership is
 * part of the MongoDB filter itself — never a post-query comparison, never resolved via a cross-
 * collection join (mirroring `findCatchRecordByIdForOwner`'s established pattern). An unknown
 * `catchRecordId`, a mismatched owner, or a Catch Record with no history all return the same empty
 * array — no distinguishing behaviour, no disclosure.
 *
 * Ordered ascending by trusted `timestamp`, tie-broken by ascending `_id` (a stable, deterministic
 * insertion-order proxy for events sharing an identical timestamp).
 *
 * @param {import('mongodb').Db} db
 * @param {{ catchRecordId: string, ownerUserId: string, limit: number,
 *   excludeEventTypes?: ReadonlyArray<string> }} params `excludeEventTypes` filters out event types the
 *   caller must not see (the fisher view hides system and staff-only events)
 * @returns {Promise<Array<object>>} Independent framework-neutral history events.
 */
export async function listCatchHistoryEventsForOwner(
  db,
  { catchRecordId, ownerUserId, limit, excludeEventTypes = [] }
) {
  assertPlainString(catchRecordId, 'catchRecordId')
  assertPlainString(ownerUserId, 'ownerUserId')
  assertSafeListLimit(limit, MAX_HISTORY_LIST_LIMIT)

  const collection = getCatchHistoryCollection(db)

  let documents
  try {
    documents = await collection
      .find({
        catchRecordId,
        ownerUserId,
        ...(excludeEventTypes.length > 0
          ? { eventType: { $nin: [...excludeEventTypes] } }
          : {})
      })
      .sort({ timestamp: 1, _id: 1 })
      .limit(limit)
      .toArray()
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      reference: catchRecordId,
      entity: LOG_ENTITY,
      fn: 'listCatchHistoryEventsForOwner',
      message: FAILURE,
      data: { limit },
      error
    })
    throw unexpectedHistoryPersistenceError(error)
  }

  const events = documents.map((document) => mapStoredDocument(document))
  logDebug({
    journey: LOG_JOURNEY,
    reference: catchRecordId,
    entity: LOG_ENTITY,
    fn: 'listCatchHistoryEventsForOwner',
    message: SUCCESS,
    data: { limit, count: events.length }
  })
  return events
}

const HISTORY_READ_PREFERENCE = 'secondaryPreferred'

function assertPageRequest({ page, pageSize }) {
  if (!Number.isInteger(page) || page < 1) {
    throw new TypeError('"page" must be a positive integer')
  }
  assertSafeListLimit(pageSize, MAX_HISTORY_LIST_LIMIT)
}

/**
 * One bounded page of history plus the total matching count. A fresh `countDocuments` per call: totals
 * are exact but, like any offset paging, a concurrent append can shift later pages by one entry.
 */
async function readHistoryPage({ collection, filter, sort, page, pageSize }) {
  let documents
  let totalItems
  try {
    documents = await collection
      .find(filter, { readPreference: HISTORY_READ_PREFERENCE })
      .sort(sort)
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .toArray()
    totalItems = await collection.countDocuments(filter, {
      readPreference: HISTORY_READ_PREFERENCE
    })
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      reference: filter.catchRecordId,
      entity: LOG_ENTITY,
      fn: 'readHistoryPage',
      message: FAILURE,
      data: { page, pageSize },
      error
    })
    throw unexpectedHistoryPersistenceError(error)
  }

  const events = documents.map((document) => mapStoredDocument(document))
  logDebug({
    journey: LOG_JOURNEY,
    reference: filter.catchRecordId,
    entity: LOG_ENTITY,
    fn: 'readHistoryPage',
    message: SUCCESS,
    data: { page, pageSize, count: events.length, totalItems }
  })
  return { events, totalItems }
}

/**
 * Staff timeline page: events of one record (any owner), restricted to the supplied visible event types,
 * newest first. Legacy events carry no `sequence`, sort after every sequenced event in a descending sort,
 * and are ordered newest-first among themselves by `timestamp` then `_id` (F-6.3).
 *
 * @param {import('mongodb').Db} db
 * @param {{ catchRecordId: string, includeEventTypes: ReadonlyArray<string>, page: number,
 *   pageSize: number }} params
 * @returns {Promise<{ events: Array<object>, totalItems: number }>}
 */
export async function listCatchHistoryPageForAdmin(
  db,
  { catchRecordId, includeEventTypes, page, pageSize }
) {
  assertPlainString(catchRecordId, 'catchRecordId')
  assertPageRequest({ page, pageSize })

  return readHistoryPage({
    collection: getCatchHistoryCollection(db),
    filter: { catchRecordId, eventType: { $in: [...includeEventTypes] } },
    sort: { sequence: -1, timestamp: -1, _id: -1 },
    page,
    pageSize
  })
}

/**
 * Owner-scoped history page, oldest first (F-6.4); ownership is part of the filter itself.
 *
 * @param {import('mongodb').Db} db
 * @param {{ catchRecordId: string, ownerUserId: string, excludeEventTypes?: ReadonlyArray<string>,
 *   page: number, pageSize: number }} params
 * @returns {Promise<{ events: Array<object>, totalItems: number }>}
 */
export async function listCatchHistoryPageForOwner(
  db,
  { catchRecordId, ownerUserId, excludeEventTypes = [], page, pageSize }
) {
  assertPlainString(catchRecordId, 'catchRecordId')
  assertPlainString(ownerUserId, 'ownerUserId')
  assertPageRequest({ page, pageSize })

  return readHistoryPage({
    collection: getCatchHistoryCollection(db),
    filter: {
      catchRecordId,
      ownerUserId,
      ...(excludeEventTypes.length > 0
        ? { eventType: { $nin: [...excludeEventTypes] } }
        : {})
    },
    sort: { timestamp: 1, _id: 1 },
    page,
    pageSize
  })
}
