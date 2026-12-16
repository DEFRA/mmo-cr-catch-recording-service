import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import {
  ARTIFACT_TYPES,
  retrieveCommittedArtifact
} from '#/catch-recording/artifact/catch-artifact.js'
import { artifactRetrievalFailedError } from '#/catch-recording/artifact/artifact-errors.js'
import {
  findSubmittedCatchRecordByReference,
  searchSubmittedCatchRecords
} from '#/catch-recording/persistence/catch-admin-persistence.js'
import { hasStructuredFilter } from '#/catch-recording/persistence/catch-admin-query.js'
import {
  assertSearchTermsAllowed,
  assertValidDates
} from './admin-search-guards.js'
import { toAdminDetail, toAdminPage } from './admin-catch-record-view.js'

const LOG_ENTITY = 'CATCH-RECORD'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

/**
 * The staff catch-record search and detail use cases (Admin UI Support F-3). Framework-neutral.
 *
 * Authorisation (`catch-record.admin.read`) is enforced at the route by the capability boundary before
 * any of this runs. These use cases are owner-agnostic by design and never reuse the owner-scoped
 * fisher operations; a record that has never been submitted does not exist for staff.
 */

function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

/**
 * The search guards shared by the list and the CSV export, so both accept exactly the same filters.
 *
 * @param {object} filters the Joi-validated search filters (no paging or sort)
 * @returns {object} the same filters, ready for the persistence filter builder
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`
 */
export function validateAdminSearchFilters(filters) {
  assertValidDates(filters)
  assertSearchTermsAllowed(filters, hasStructuredFilter(filters))

  return filters
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.query the Joi-validated query (filters, `page`, `pageSize`, `sort`)
 * @returns {Promise<object>} `{ items, page, pageSize, totalItems, totalPages }`
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`
 */
export async function searchAdminCatchRecords({ db, query }) {
  try {
    const { page, pageSize, sort, ...filters } = query
    const criteria = validateAdminSearchFilters(filters)

    const result = await searchSubmittedCatchRecords(db, {
      criteria,
      sort,
      page,
      pageSize
    })

    const response = toAdminPage(result, { page, pageSize })

    logDebug({
      journey: 'ADMIN-SEARCH',
      entity: LOG_ENTITY,
      fn: 'searchAdminCatchRecords',
      message: SUCCESS,
      data: { page, pageSize, totalItems: response.totalItems }
    })

    return response
  } catch (error) {
    logError({
      journey: 'ADMIN-SEARCH',
      entity: LOG_ENTITY,
      fn: 'searchAdminCatchRecords',
      message: FAILURE,
      error
    })
    throw error
  }
}

async function readSubmissionSnapshot(
  catchArtifactStore,
  { catchRecord, submissionNumber }
) {
  const committed = (catchRecord.artifacts ?? []).some(
    (artifact) =>
      artifact.submissionNumber === submissionNumber &&
      artifact.type === ARTIFACT_TYPES.JSON_SNAPSHOT
  )
  if (!committed) {
    throw catchRecordNotFoundError()
  }

  const { body } = await retrieveCommittedArtifact(catchArtifactStore, {
    catchRecordId: catchRecord.id,
    submissionNumber,
    type: ARTIFACT_TYPES.JSON_SNAPSHOT
  })

  try {
    return JSON.parse(body.toString('utf8'))
  } catch (cause) {
    throw artifactRetrievalFailedError(cause)
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.catchArtifactStore
 * @param {string} input.reference the Trip ID (exact, already upper-cased)
 * @param {number} [input.submission] the submission to show (default: the latest submitted)
 * @returns {Promise<object>} the detail read model
 * @throws {ApplicationError} `CATCH_RECORD_NOT_FOUND` for an unknown reference, a never-submitted draft
 *   or an unknown submission
 */
export async function getAdminCatchRecord({
  db,
  catchArtifactStore,
  reference,
  submission
}) {
  try {
    const catchRecord = await findSubmittedCatchRecordByReference(db, {
      reference
    })
    if (!catchRecord) {
      throw catchRecordNotFoundError()
    }

    const submissionNumber = submission ?? catchRecord.numberOfSubmissions
    if (
      !Number.isInteger(submissionNumber) ||
      submissionNumber < 1 ||
      submissionNumber > catchRecord.numberOfSubmissions
    ) {
      throw catchRecordNotFoundError()
    }

    const snapshot = await readSubmissionSnapshot(catchArtifactStore, {
      catchRecord,
      submissionNumber
    })

    const detail = toAdminDetail({ catchRecord, snapshot, submissionNumber })

    logDebug({
      journey: 'ADMIN-VIEW',
      reference,
      entity: LOG_ENTITY,
      fn: 'getAdminCatchRecord',
      message: SUCCESS,
      data: { submissionNumber }
    })

    return detail
  } catch (error) {
    logError({
      journey: 'ADMIN-VIEW',
      reference,
      entity: LOG_ENTITY,
      fn: 'getAdminCatchRecord',
      message: FAILURE,
      error
    })
    throw error
  }
}
