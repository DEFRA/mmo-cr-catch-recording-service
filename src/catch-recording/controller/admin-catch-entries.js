import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import { deriveAdminDisplayStatus } from '#/catch-recording/domain/admin-display-status.js'
import { CATCH_ENTRY_MAX_RESOLVED_VALUES } from '#/catch-recording/persistence/catch-entries-query.js'
import {
  findSubmittedRecordIdsForSearch,
  searchCatchEntries
} from '#/catch-recording/persistence/catch-entries-persistence.js'
import {
  assertSearchTermsAllowed,
  assertValidDates
} from './admin-search-guards.js'
import { resolveVocabularyKeys } from './admin-catch-entry-vocabulary.js'

/**
 * The staff catch-entry ("Trip breakdown") search use case (Admin UI Support F-8). Framework-neutral and
 * owner-agnostic; `catch-record.admin.read-breakdown` is enforced at the route.
 *
 * Reads only the `catch-entries` read model, the record search fields (to resolve `vessel` and `s` to a
 * bounded list of record ids) and the cached vocabularies. It never reads Reference Data and never unwinds
 * a canonical record.
 */

const TRIP_TEXT_CRITERIA = Object.freeze(['s', 'vessel'])

/** Contains filters that resolve against a vocabulary, and the vocabularies each one searches. */
const VOCABULARY_FILTERS = Object.freeze([
  { filter: 'species', vocabularies: ['species'], criterion: 'speciesCodes' },
  { filter: 'gearType', vocabularies: ['gear'], criterion: 'gearIds' },
  {
    filter: 'port',
    vocabularies: ['departurePort', 'returnPort'],
    criterion: 'portCodes'
  },
  {
    filter: 'adminPort',
    vocabularies: ['adminPort'],
    criterion: 'adminPortCodes'
  }
])

function filterTooBroadError(field) {
  return new ApplicationError({
    category: 'INVALID_REQUEST',
    code: 'FILTER_TOO_BROAD',
    message: `The "${field}" filter matches too many values. Narrow the search.`,
    details: [
      {
        path: field,
        code: 'FILTER_TOO_BROAD',
        max: CATCH_ENTRY_MAX_RESOLVED_VALUES
      }
    ]
  })
}

/**
 * A `vessel` or `s` term is resolved against the catch-record search fields, so a term too short for the
 * trigram index is acceptable only when the trip-end range narrows the records it scans.
 */
function hasNarrowingFilter(query) {
  return query.tripEndFrom !== undefined || query.tripEndTo !== undefined
}

const NULLABLE_ENTRY_FIELDS = Object.freeze([
  'tripEndDate',
  'vessel',
  'departureDate',
  'departurePort',
  'returnPort',
  'adminPort',
  'species',
  'gear',
  'weightKg',
  'retainedWeightKg',
  'belowMinimumSizeKg',
  'discardedKg',
  'statisticalRectangle',
  'createdBy',
  'createdAt',
  'receivedAt',
  'channel',
  'retainedCatch',
  'amendmentReason'
])

function toEntryItem(row) {
  return {
    reference: row.reference,
    ...Object.fromEntries(
      NULLABLE_ENTRY_FIELDS.map((field) => [field, row[field] ?? null])
    ),
    gearMeasurements: row.gearMeasurements ?? [],
    displayStatus: deriveAdminDisplayStatus(row),
    lateSubmission: row.lateSubmission ?? false
  }
}

async function resolveVocabularyCriteria({ db, query, ttlSeconds }) {
  const criteria = {}

  for (const { filter, vocabularies, criterion } of VOCABULARY_FILTERS) {
    if (query[filter] === undefined) {
      continue
    }

    const keys = await resolveVocabularyKeys({
      db,
      vocabularies,
      term: query[filter],
      ttlSeconds
    })
    if (keys.length > CATCH_ENTRY_MAX_RESOLVED_VALUES) {
      throw filterTooBroadError(filter)
    }

    criteria[criterion] = keys
  }

  return criteria
}

async function resolveRecordIds({ db, query }) {
  if (TRIP_TEXT_CRITERIA.every((field) => query[field] === undefined)) {
    return undefined
  }

  const { recordIds, tooBroad } = await findSubmittedRecordIdsForSearch(db, {
    criteria: {
      s: query.s,
      vessel: query.vessel,
      tripEndFrom: query.tripEndFrom,
      tripEndTo: query.tripEndTo
    }
  })
  if (tooBroad) {
    throw filterTooBroadError(query.s === undefined ? 'vessel' : 's')
  }

  return recordIds
}

function isUnsatisfiable(criteria) {
  return Object.values(criteria).some(
    (value) => Array.isArray(value) && value.length === 0
  )
}

/**
 * Validates the entry filters and resolves them to the persistence criteria. Shared by the search and the
 * CSV export so both accept exactly the same filters.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.filters the Joi-validated filters (no paging or sort)
 * @param {number} input.facetCacheTtlSeconds the vocabulary cache lifetime
 * @returns {Promise<{ criteria: object, unsatisfiable: boolean }>} `unsatisfiable` when a text filter
 *   resolved to nothing, so no entry can match
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`, `FILTER_TOO_BROAD`
 */
export async function resolveEntrySearchCriteria({
  db,
  filters,
  facetCacheTtlSeconds
}) {
  assertValidDates(filters)
  assertSearchTermsAllowed(
    filters,
    hasNarrowingFilter(filters),
    TRIP_TEXT_CRITERIA
  )

  const criteria = {
    tripEndFrom: filters.tripEndFrom,
    tripEndTo: filters.tripEndTo,
    weightMin: filters.weightMin,
    weightMax: filters.weightMax,
    ...(await resolveVocabularyCriteria({
      db,
      query: filters,
      ttlSeconds: facetCacheTtlSeconds
    })),
    recordIds: await resolveRecordIds({ db, query: filters })
  }

  return { criteria, unsatisfiable: isUnsatisfiable(criteria) }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.query the Joi-validated query (filters, `page`, `pageSize`, `sort`)
 * @param {number} input.facetCacheTtlSeconds the vocabulary cache lifetime
 * @returns {Promise<object>} `{ items, page, pageSize, totalItems, totalPages }`
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`, `FILTER_TOO_BROAD`
 */
export async function searchAdminCatchEntries({
  db,
  query,
  facetCacheTtlSeconds
}) {
  try {
    const { page, pageSize, sort, ...filters } = query
    const { criteria, unsatisfiable } = await resolveEntrySearchCriteria({
      db,
      filters,
      facetCacheTtlSeconds
    })

    // A text filter that resolved to nothing can match no entry, so the entries are never queried
    const result = unsatisfiable
      ? { rows: [], totalItems: 0 }
      : await searchCatchEntries(db, { criteria, sort, page, pageSize })

    const response = {
      items: result.rows.map(toEntryItem),
      page,
      pageSize,
      totalItems: result.totalItems,
      totalPages: Math.ceil(result.totalItems / pageSize)
    }

    logDebug({
      journey: 'ADMIN-SEARCH',
      entity: 'CATCH-ENTRIES',
      fn: 'searchAdminCatchEntries',
      message: 'SUCCESS',
      data: { page, pageSize, totalItems: result.totalItems, unsatisfiable }
    })

    return response
  } catch (error) {
    logError({
      journey: 'ADMIN-SEARCH',
      entity: 'CATCH-ENTRIES',
      fn: 'searchAdminCatchEntries',
      message: 'FAILURE',
      error
    })
    throw error
  }
}
