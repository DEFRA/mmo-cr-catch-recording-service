import { getCatchRecordCollection } from './catch-record-collection.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import { toCanonicalRecord } from './catch-record-mapper.js'
import {
  assertNonNegativeInteger,
  assertPlainString,
  assertSafeListLimit
} from './persistence-guards.js'
import {
  malformedDocumentError,
  unexpectedPersistenceError
} from './catch-persistence-errors.js'
import {
  ADMIN_MAX_PAGE_SIZE,
  SUBMITTED_AT_LEAST_ONCE,
  buildAdminSearchFilter,
  buildAdminSort
} from './catch-admin-query.js'

const LOG_JOURNEY = 'PERSISTENCE'
const LOG_ENTITY = 'CATCH-RECORD'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

/**
 * `CatchAdminPersistence`: the read-only, staff-scoped access to Catch Records (Admin UI Support F-3).
 *
 * Deliberately a separate module from the owner-scoped `catch-persistence.js`: nothing here is reachable
 * from a fisher route, and nothing in `catch-persistence.js` gained an "unrestricted" mode. Every read
 * is restricted to records submitted at least once, so a never-submitted draft is never visible to staff.
 * Read-only by construction (no write primitive is exported); reads prefer a secondary (F-3.6).
 */

/** Admin queries go to a secondary where the platform provides replicas (F-3.6). */
const ADMIN_READ_PREFERENCE = 'secondaryPreferred'

/** The explicit list-row projection: only what a staff list row needs, never gears or catches. */
const LIST_ROW_PROJECTION = Object.freeze({
  _id: 1,
  catchRecordReference: 1,
  status: 1,
  numberOfSubmissions: 1,
  lateSubmission: 1,
  retainedCatch: 1,
  channel: 1,
  createdAt: 1,
  receivedAt: 1,
  createdBySnapshot: 1,
  'trip.dateStarted': 1,
  'trip.dateEnded': 1,
  'vessel.id': 1,
  'vessel.nameSnapshot': 1,
  'vessel.externalMarkSnapshot': 1,
  'vessel.rssSnapshot': 1,
  'vessel.administrationSnapshot': 1,
  'vessel.adminPortSnapshot': 1
})

/**
 * @param {object} document a projected stored document
 * @returns {Readonly<object>} the list row shape (stored values only, no presentation)
 */
function toListRow(document) {
  return Object.freeze({
    id: document._id,
    catchRecordReference: document.catchRecordReference,
    status: document.status,
    numberOfSubmissions: document.numberOfSubmissions,
    lateSubmission: document.lateSubmission ?? false,
    retainedCatch: document.retainedCatch ?? null,
    channel: document.channel ?? null,
    createdAt: document.createdAt ?? null,
    receivedAt: document.receivedAt ?? null,
    createdBySnapshot: document.createdBySnapshot ?? null,
    trip: document.trip ?? null,
    vessel: document.vessel ?? null
  })
}

/**
 * @param {import('mongodb').Db} db
 * @param {{
 *   criteria: object,
 *   sort?: string,
 *   page: number,
 *   pageSize: number
 * }} params validated search criteria (see `buildAdminSearchFilter`), a bounded 1-based page
 * @returns {Promise<{ rows: ReadonlyArray<object>, totalItems: number }>}
 */
export async function searchSubmittedCatchRecords(
  db,
  { criteria, sort, page, pageSize }
) {
  assertSafeListLimit(pageSize, ADMIN_MAX_PAGE_SIZE)
  if (!Number.isInteger(page) || page < 1) {
    throw new TypeError('"page" must be a positive integer')
  }

  const filter = buildAdminSearchFilter(criteria)
  const collection = getCatchRecordCollection(db)
  const options = { readPreference: ADMIN_READ_PREFERENCE }

  try {
    const [documents, totalItems] = await Promise.all([
      collection
        .find(filter, { ...options, projection: LIST_ROW_PROJECTION })
        .sort(buildAdminSort(sort))
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .toArray(),
      collection.countDocuments(filter, options)
    ])

    const rows = documents.map(toListRow)
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'searchSubmittedCatchRecords',
      message: SUCCESS,
      data: { page, pageSize, count: rows.length, totalItems }
    })
    return { rows, totalItems }
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'searchSubmittedCatchRecords',
      message: FAILURE,
      data: { page, pageSize },
      error
    })
    throw unexpectedPersistenceError(error)
  }
}

/** Export batches are fetched from the cursor this many rows at a time, so memory never grows with rows. */
const EXPORT_BATCH_SIZE = 500

/**
 * Whether more than `limit` submitted records match, without counting them: the id of the row at index
 * `limit` is probed, which is equivalent to `limit(limit + 1)`.
 *
 * @param {import('mongodb').Db} db
 * @param {{ criteria: object, limit: number }} params
 * @returns {Promise<boolean>}
 */
export async function hasMoreSubmittedCatchRecordsThan(
  db,
  { criteria, limit }
) {
  assertNonNegativeInteger(limit, 'limit')

  try {
    const probe = await getCatchRecordCollection(db)
      .find(buildAdminSearchFilter(criteria), {
        readPreference: ADMIN_READ_PREFERENCE,
        projection: { _id: 1 }
      })
      .skip(limit)
      .limit(1)
      .toArray()

    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'hasMoreSubmittedCatchRecordsThan',
      message: SUCCESS,
      data: { limit, hasMore: probe.length > 0 }
    })
    return probe.length > 0
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'hasMoreSubmittedCatchRecordsThan',
      message: FAILURE,
      data: { limit },
      error
    })
    throw unexpectedPersistenceError(error)
  }
}

/**
 * Streams at most `limit` submitted records one list row at a time from a single batched cursor; the
 * cursor is closed when the consumer stops early.
 *
 * @param {import('mongodb').Db} db
 * @param {{ criteria: object, sort?: string, limit: number }} params
 * @returns {AsyncGenerator<Readonly<object>>}
 */
export async function* streamSubmittedCatchRecords(
  db,
  { criteria, sort, limit }
) {
  assertNonNegativeInteger(limit, 'limit')
  // A MongoDB cursor limit of 0 means "no limit", so a zero cap must never reach it
  if (limit === 0) {
    return
  }

  const cursor = getCatchRecordCollection(db)
    .find(buildAdminSearchFilter(criteria), {
      readPreference: ADMIN_READ_PREFERENCE,
      projection: LIST_ROW_PROJECTION
    })
    .sort(buildAdminSort(sort))
    .limit(limit)
    .batchSize(EXPORT_BATCH_SIZE)

  let streamed = 0
  try {
    for await (const document of cursor) {
      streamed += 1
      yield toListRow(document)
    }
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'streamSubmittedCatchRecords',
      message: SUCCESS,
      data: { limit, count: streamed }
    })
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'streamSubmittedCatchRecords',
      message: FAILURE,
      data: { limit, count: streamed },
      error
    })
    throw unexpectedPersistenceError(error)
  } finally {
    await cursor.close()
  }
}

/**
 * The submitted record with this exact Trip ID, owner-agnostic. `null` for an unknown reference or a
 * record that has never been submitted.
 *
 * @param {import('mongodb').Db} db
 * @param {{ reference: string }} params
 * @returns {Promise<import('../domain/canonical-catch-record.js').CatchRecord|null>}
 */
export async function findSubmittedCatchRecordByReference(db, { reference }) {
  assertPlainString(reference, 'reference')

  let document
  try {
    document = await getCatchRecordCollection(db).findOne(
      { catchRecordReference: reference, ...SUBMITTED_AT_LEAST_ONCE },
      { readPreference: ADMIN_READ_PREFERENCE }
    )
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'findSubmittedCatchRecordByReference',
      message: FAILURE,
      error
    })
    throw unexpectedPersistenceError(error)
  }

  if (!document) {
    logDebug({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'findSubmittedCatchRecordByReference',
      message: SUCCESS,
      data: { found: false }
    })
    return null
  }

  try {
    const record = toCanonicalRecord(document)
    logDebug({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'findSubmittedCatchRecordByReference',
      message: SUCCESS,
      data: { found: true, version: record.version }
    })
    return record
  } catch (cause) {
    logError({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'findSubmittedCatchRecordByReference',
      message: FAILURE,
      error: cause
    })
    throw malformedDocumentError(cause)
  }
}
