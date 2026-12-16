import { Readable } from 'node:stream'
import { logError, logInfo } from '#/common/helpers/logging/trace-log.js'

import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import {
  CATCH_ENTRY_EXPORT_COLUMNS,
  CATCH_RECORD_EXPORT_COLUMNS,
  buildExportFilename
} from '#/catch-recording/domain/admin-export-columns.js'
import { toCsvLine } from '#/catch-recording/domain/csv.js'
import { formatIsoBusinessDate } from '#/catch-recording/domain/export-format.js'
import {
  hasMoreSubmittedCatchRecordsThan,
  streamSubmittedCatchRecords
} from '#/catch-recording/persistence/catch-admin-persistence.js'
import {
  hasMoreCatchEntriesThan,
  streamCatchEntries
} from '#/catch-recording/persistence/catch-entries-persistence.js'
import { listCatchNotesForRecords } from '#/catch-recording/persistence/catch-notes-persistence.js'
import { validateAdminSearchFilters } from './admin-catch-records.js'
import { resolveEntrySearchCriteria } from './admin-catch-entries.js'

const LOG_JOURNEY = 'ADMIN-EXPORT'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

/**
 * The staff CSV export use cases (Admin UI Support F-9). Framework-neutral.
 *
 * Both exports validate exactly the filters of the matching search, refuse an over-cap filter before any
 * byte is written (`EXPORT_TOO_LARGE`, never a count), then stream rows from one batched cursor that is
 * also hard-limited to the cap, so memory does not grow with the number of rows. Authorisation
 * (`catch-record.admin.export`, plus `catch-record.admin.read-breakdown` for entries) is enforced at the
 * route before any of this runs.
 */

export const EXPORT_KINDS = Object.freeze({
  CATCH_RECORDS: 'catch-records',
  CATCH_ENTRIES: 'catch-entries'
})

const NOTE_LOOKUP_BATCH_SIZE = 500

function exportTooLargeError(limit) {
  return new ApplicationError({
    category: 'BUSINESS_VALIDATION_FAILURE',
    code: 'EXPORT_TOO_LARGE',
    message: `More than ${limit} rows match. Narrow the filters.`,
    details: [
      {
        code: 'EXPORT_TOO_LARGE',
        message: `More than ${limit} rows match. Narrow the filters.`,
        limit
      }
    ]
  })
}

async function* inBatches(rows, size) {
  let batch = []
  for await (const row of rows) {
    batch.push(row)
    if (batch.length === size) {
      yield batch
      batch = []
    }
  }

  if (batch.length > 0) {
    yield batch
  }
}

/** The filter names that were supplied; values can be personal data, so they are never reported here. */
export function describeExportFilters(filters) {
  return Object.keys(filters).filter((name) => filters[name] !== undefined)
}

function definedFilters(filters) {
  return Object.fromEntries(
    describeExportFilters(filters).map((name) => [name, filters[name]])
  )
}

/**
 * Wraps the row source in the CSV text stream. The header is always written first; `onExported` is called
 * exactly once when the stream ends (or is abandoned) with the rows that actually left the service.
 */
function toCsvStream({ columns, lines, onExported }) {
  let rowCount = 0
  let completed = false

  async function* generate() {
    try {
      yield toCsvLine(columns.map((column) => column.header))
      for await (const line of lines()) {
        yield line
        // Counted once the consumer has asked for the next chunk, i.e. the row has left this generator
        rowCount += 1
      }
      completed = true
    } finally {
      await onExported({ rowCount, completed })
    }
  }

  // Hapi only streams a Readable that is not in object mode
  return Readable.from(generate(), { objectMode: false })
}

function recordLines({ db, criteria, sort, maxRows, timeZone }) {
  const context = { timeZone }

  return async function* lines() {
    for await (const row of streamSubmittedCatchRecords(db, {
      criteria,
      sort,
      limit: maxRows
    })) {
      yield toCsvLine(
        CATCH_RECORD_EXPORT_COLUMNS.map((column) => column.read(row, context))
      )
    }
  }
}

function entryLines({ db, criteria, unsatisfiable, sort, maxRows, timeZone }) {
  return async function* lines() {
    if (unsatisfiable) {
      return
    }

    const rows = streamCatchEntries(db, { criteria, sort, limit: maxRows })
    for await (const batch of inBatches(rows, NOTE_LOOKUP_BATCH_SIZE)) {
      const notesByRecord = await listCatchNotesForRecords(db, {
        catchRecordIds: [...new Set(batch.map((row) => row.recordId))]
      })

      for (const row of batch) {
        const context = { timeZone, notes: notesByRecord.get(row.recordId) }
        yield toCsvLine(
          CATCH_ENTRY_EXPORT_COLUMNS.map((column) => column.read(row, context))
        )
      }
    }
  }
}

function buildResult({
  kind,
  columns,
  lines,
  filters,
  now,
  timeZone,
  onExported
}) {
  return {
    filename: buildExportFilename(kind, formatIsoBusinessDate(now, timeZone)),
    stream: toCsvStream({
      columns,
      lines,
      onExported: (outcome) =>
        onExported({
          kind,
          filterNames: describeExportFilters(filters),
          filters: definedFilters(filters),
          ...outcome
        })
    })
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.query the Joi-validated query; `page` and `pageSize` are ignored
 * @param {number} input.maxRows the row cap (`EXPORT_MAX_ROWS`)
 * @param {string} input.timeZone the business timezone
 * @param {Date} [input.now]
 * @param {(event: object) => Promise<void>|void} input.onExported the audit hook (`TRIP_DATA_EXPORTED`)
 * @returns {Promise<{ filename: string, stream: import('node:stream').Readable }>}
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`, `EXPORT_TOO_LARGE`
 */
export async function exportAdminCatchRecords({
  db,
  query,
  maxRows,
  timeZone,
  now = new Date(),
  onExported
}) {
  try {
    const { page, pageSize, sort, ...filters } = query
    const criteria = validateAdminSearchFilters(filters)

    if (
      await hasMoreSubmittedCatchRecordsThan(db, { criteria, limit: maxRows })
    ) {
      throw exportTooLargeError(maxRows)
    }

    const result = buildResult({
      kind: EXPORT_KINDS.CATCH_RECORDS,
      columns: CATCH_RECORD_EXPORT_COLUMNS,
      lines: recordLines({ db, criteria, sort, maxRows, timeZone }),
      filters,
      now,
      timeZone,
      onExported
    })

    logInfo({
      journey: LOG_JOURNEY,
      entity: 'CATCH-RECORDS',
      fn: 'exportAdminCatchRecords',
      message: SUCCESS,
      data: { maxRows }
    })

    return result
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: 'CATCH-RECORDS',
      fn: 'exportAdminCatchRecords',
      message: FAILURE,
      data: { maxRows },
      error
    })
    throw error
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.query the Joi-validated query; `page` and `pageSize` are ignored
 * @param {number} input.maxRows the row cap (`EXPORT_MAX_ROWS`)
 * @param {string} input.timeZone the business timezone
 * @param {number} input.facetCacheTtlSeconds the vocabulary cache lifetime
 * @param {Date} [input.now]
 * @param {(event: object) => Promise<void>|void} input.onExported the audit hook (`TRIP_DATA_EXPORTED`)
 * @returns {Promise<{ filename: string, stream: import('node:stream').Readable }>}
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`, `FILTER_TOO_BROAD`, `EXPORT_TOO_LARGE`
 */
export async function exportAdminCatchEntries({
  db,
  query,
  maxRows,
  timeZone,
  facetCacheTtlSeconds,
  now = new Date(),
  onExported
}) {
  try {
    const { page, pageSize, sort, ...filters } = query
    const { criteria, unsatisfiable } = await resolveEntrySearchCriteria({
      db,
      filters,
      facetCacheTtlSeconds
    })

    if (
      !unsatisfiable &&
      (await hasMoreCatchEntriesThan(db, { criteria, limit: maxRows }))
    ) {
      throw exportTooLargeError(maxRows)
    }

    const result = buildResult({
      kind: EXPORT_KINDS.CATCH_ENTRIES,
      columns: CATCH_ENTRY_EXPORT_COLUMNS,
      lines: entryLines({
        db,
        criteria,
        unsatisfiable,
        sort,
        maxRows,
        timeZone
      }),
      filters,
      now,
      timeZone,
      onExported
    })

    logInfo({
      journey: LOG_JOURNEY,
      entity: 'CATCH-ENTRIES',
      fn: 'exportAdminCatchEntries',
      message: SUCCESS,
      data: { maxRows, unsatisfiable }
    })

    return result
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: 'CATCH-ENTRIES',
      fn: 'exportAdminCatchEntries',
      message: FAILURE,
      data: { maxRows },
      error
    })
    throw error
  }
}
