import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import { getCatchEntriesCollection } from './catch-entries-collection.js'
import {
  CATCH_ENTRY_MAX_PAGE_SIZE,
  CATCH_ENTRY_MAX_RESOLVED_VALUES,
  buildCatchEntryFilter,
  buildCatchEntrySort
} from './catch-entries-query.js'
import { getCatchRecordCollection } from './catch-record-collection.js'
import { buildAdminSearchFilter } from './catch-admin-query.js'
import {
  assertNonNegativeInteger,
  assertPlainString,
  assertSafeListLimit
} from './persistence-guards.js'
import { unexpectedPersistenceError } from './catch-persistence-errors.js'

const LOG_JOURNEY = 'PERSISTENCE'
const LOG_ENTITY = 'CATCH-ENTRIES'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

/**
 * `CatchEntriesPersistence`: the derived `catch-entries` read model (Admin UI Support F-8). Two jobs:
 * keep the latest submitted version of one record's entries in step with the record, and serve the staff
 * search. Reads prefer a secondary (F-3.6). It owns no source-of-truth data: dropping the collection and
 * rebuilding it loses nothing.
 */

const ADMIN_READ_PREFERENCE = 'secondaryPreferred'
const VOCABULARY_MAX_TIME_MS = 15_000

const ENTRY_PROJECTION = Object.freeze({
  reference: 1,
  gearSequence: 1,
  tripEndDate: 1,
  departureDate: 1,
  departurePort: 1,
  returnPort: 1,
  vessel: 1,
  adminPort: 1,
  species: 1,
  gear: 1,
  weightKg: 1,
  retainedWeightKg: 1,
  belowMinimumSizeKg: 1,
  discardedKg: 1,
  gearMeasurements: 1,
  statisticalRectangle: 1,
  createdBy: 1,
  createdAt: 1,
  receivedAt: 1,
  channel: 1,
  retainedCatch: 1,
  numberOfSubmissions: 1,
  lateSubmission: 1,
  amendmentReason: 1
})

/** The closed set of vocabularies: the stored key path and name path of each filterable facet. */
/** An export row needs the owning record id to look up its notes; the page projection never returns it. */
const EXPORT_ENTRY_PROJECTION = Object.freeze({
  ...ENTRY_PROJECTION,
  recordId: 1
})

/** Export batches are fetched from the cursor this many rows at a time, so memory never grows with rows. */
const EXPORT_BATCH_SIZE = 500

const VOCABULARY_PATHS = Object.freeze({
  species: Object.freeze({ key: 'species.faoCode', name: 'species.name' }),
  gear: Object.freeze({ key: 'gear.id', name: 'gear.name' }),
  departurePort: Object.freeze({
    key: 'departurePort.code',
    name: 'departurePort.name'
  }),
  returnPort: Object.freeze({
    key: 'returnPort.code',
    name: 'returnPort.name'
  }),
  adminPort: Object.freeze({ key: 'adminPort.code', name: 'adminPort.name' })
})

export const CATCH_ENTRY_VOCABULARIES = Object.freeze(
  Object.keys(VOCABULARY_PATHS)
)

/**
 * Makes the stored entries of one record exactly `entries`: upserts every new entry by its deterministic
 * `_id`, then removes entries of that record that are no longer present (a superseded amendment). Each
 * entry is replaced atomically, so a reader never sees a duplicate; the whole set is eventually
 * consistent, and safe to repeat.
 *
 * @param {import('mongodb').Db} db
 * @param {{ recordId: string, entries: ReadonlyArray<{ _id: string, recordId: string }> }} params
 * @returns {Promise<{ written: number, removed: number }>}
 */
export async function syncCatchEntriesForRecord(db, { recordId, entries }) {
  assertPlainString(recordId, 'recordId')
  if (entries.some((entry) => entry.recordId !== recordId)) {
    throw new TypeError('Every entry must belong to the supplied record')
  }

  const collection = getCatchEntriesCollection(db)

  try {
    if (entries.length > 0) {
      await collection.bulkWrite(
        entries.map((entry) => ({
          replaceOne: {
            filter: { _id: entry._id },
            replacement: entry,
            upsert: true
          }
        })),
        { ordered: false }
      )
    }

    const stale = await collection.deleteMany({
      recordId,
      _id: { $nin: entries.map((entry) => entry._id) }
    })

    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      reference: recordId,
      fn: 'syncCatchEntriesForRecord',
      message: SUCCESS,
      data: { written: entries.length, removed: stale.deletedCount }
    })

    return { written: entries.length, removed: stale.deletedCount }
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      reference: recordId,
      fn: 'syncCatchEntriesForRecord',
      message: FAILURE,
      error
    })
    throw unexpectedPersistenceError(error)
  }
}

/**
 * @param {import('mongodb').Db} db
 * @param {{ criteria: object, sort?: string, page: number, pageSize: number }} params resolved criteria
 *   (see `buildCatchEntryFilter`) and a bounded 1-based page
 * @returns {Promise<{ rows: ReadonlyArray<object>, totalItems: number }>}
 */
export async function searchCatchEntries(
  db,
  { criteria, sort, page, pageSize }
) {
  assertSafeListLimit(pageSize, CATCH_ENTRY_MAX_PAGE_SIZE)
  if (!Number.isInteger(page) || page < 1) {
    throw new TypeError('"page" must be a positive integer')
  }

  const filter = buildCatchEntryFilter(criteria)
  const collection = getCatchEntriesCollection(db)
  const options = { readPreference: ADMIN_READ_PREFERENCE }

  try {
    const [rows, totalItems] = await Promise.all([
      collection
        .find(filter, { ...options, projection: ENTRY_PROJECTION })
        .sort(buildCatchEntrySort(sort))
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .toArray(),
      collection.countDocuments(filter, options)
    ])

    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'searchCatchEntries',
      message: SUCCESS,
      data: { page, pageSize, count: rows.length, totalItems }
    })

    return {
      rows: rows.map((row) => Object.freeze({ ...row })),
      totalItems
    }
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'searchCatchEntries',
      message: FAILURE,
      data: { page, pageSize },
      error
    })
    throw unexpectedPersistenceError(error)
  }
}

/**
 * Whether more than `limit` entries match, without counting them: the id of the row at index `limit` is
 * probed, which is equivalent to `limit(limit + 1)`.
 *
 * @param {import('mongodb').Db} db
 * @param {{ criteria: object, limit: number }} params
 * @returns {Promise<boolean>}
 */
export async function hasMoreCatchEntriesThan(db, { criteria, limit }) {
  assertNonNegativeInteger(limit, 'limit')

  try {
    const probe = await getCatchEntriesCollection(db)
      .find(buildCatchEntryFilter(criteria), {
        readPreference: ADMIN_READ_PREFERENCE,
        projection: { _id: 1 }
      })
      .skip(limit)
      .limit(1)
      .toArray()

    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'hasMoreCatchEntriesThan',
      message: SUCCESS,
      data: { limit, hasMore: probe.length > 0 }
    })

    return probe.length > 0
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'hasMoreCatchEntriesThan',
      message: FAILURE,
      data: { limit },
      error
    })
    throw unexpectedPersistenceError(error)
  }
}

/**
 * Streams at most `limit` entries one row at a time from a single batched cursor; the cursor is closed
 * when the consumer stops early.
 *
 * @param {import('mongodb').Db} db
 * @param {{ criteria: object, sort?: string, limit: number }} params
 * @returns {AsyncGenerator<Readonly<object>>}
 */
export async function* streamCatchEntries(db, { criteria, sort, limit }) {
  assertNonNegativeInteger(limit, 'limit')
  // A MongoDB cursor limit of 0 means "no limit", so a zero cap must never reach it
  if (limit === 0) {
    return
  }

  const cursor = getCatchEntriesCollection(db)
    .find(buildCatchEntryFilter(criteria), {
      readPreference: ADMIN_READ_PREFERENCE,
      projection: EXPORT_ENTRY_PROJECTION
    })
    .sort(buildCatchEntrySort(sort))
    .limit(limit)
    .batchSize(EXPORT_BATCH_SIZE)

  try {
    let streamed = 0
    for await (const row of cursor) {
      streamed += 1
      yield Object.freeze({ ...row })
    }
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'streamCatchEntries',
      message: SUCCESS,
      data: { limit, streamed }
    })
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'streamCatchEntries',
      message: FAILURE,
      data: { limit },
      error
    })
    throw unexpectedPersistenceError(error)
  } finally {
    await cursor.close()
  }
}

/**
 * The distinct `{ key, name }` pairs present in `catch-entries` for one facet. Answered from the facet's
 * `key, name` index and cached by the caller - never a collection scan on the request path.
 *
 * @param {import('mongodb').Db} db
 * @param {{ vocabulary: 'species'|'gear'|'departurePort'|'returnPort'|'adminPort' }} params
 * @returns {Promise<Array<{ key: string, name: string|null }>>} entries whose key is present
 */
export async function listCatchEntryVocabulary(db, { vocabulary }) {
  if (!Object.hasOwn(VOCABULARY_PATHS, vocabulary)) {
    throw new TypeError(`"${String(vocabulary)}" is not a known vocabulary`)
  }

  const { key, name } = VOCABULARY_PATHS[vocabulary]

  try {
    const groups = await getCatchEntriesCollection(db)
      .aggregate(
        [
          { $group: { _id: { key: `$${key}`, name: `$${name}` } } },
          { $match: { '_id.key': { $type: 'string' } } }
        ],
        {
          readPreference: ADMIN_READ_PREFERENCE,
          maxTimeMS: VOCABULARY_MAX_TIME_MS,
          allowDiskUse: true
        }
      )
      .toArray()

    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'listCatchEntryVocabulary',
      message: SUCCESS,
      data: { vocabulary, count: groups.length }
    })

    return groups.map((group) => ({
      key: group._id.key,
      name: typeof group._id.name === 'string' ? group._id.name : null
    }))
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'listCatchEntryVocabulary',
      message: FAILURE,
      data: { vocabulary },
      error
    })
    throw unexpectedPersistenceError(error)
  }
}

/**
 * Resolves the trip-level text filters (`s`, `vessel`) to a bounded list of record ids through the
 * catch-record search fields (F-3.6) - never by scanning entries.
 *
 * @param {import('mongodb').Db} db
 * @param {{ criteria: object }} params the F-3.1 text/date criteria (`s`, `vessel`, `tripEndFrom/To`)
 * @returns {Promise<{ recordIds: string[], tooBroad: boolean }>} `tooBroad` when more than the bound match
 */
export async function findSubmittedRecordIdsForSearch(db, { criteria }) {
  const filter = buildAdminSearchFilter(criteria)

  try {
    const documents = await getCatchRecordCollection(db)
      .find(filter, {
        readPreference: ADMIN_READ_PREFERENCE,
        projection: { _id: 1 }
      })
      .limit(CATCH_ENTRY_MAX_RESOLVED_VALUES + 1)
      .toArray()

    const tooBroad = documents.length > CATCH_ENTRY_MAX_RESOLVED_VALUES
    logDebug({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'findSubmittedRecordIdsForSearch',
      message: SUCCESS,
      data: { tooBroad }
    })
    return {
      recordIds: documents
        .slice(0, CATCH_ENTRY_MAX_RESOLVED_VALUES)
        .map((document) => document._id),
      tooBroad
    }
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'findSubmittedRecordIdsForSearch',
      message: FAILURE,
      error
    })
    throw unexpectedPersistenceError(error)
  }
}
