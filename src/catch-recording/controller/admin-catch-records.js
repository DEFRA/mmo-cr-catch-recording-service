import { ApplicationError } from '#/common/helpers/errors/application-error.js'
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
  TRIGRAM_LENGTH,
  normaliseSearchText
} from '#/catch-recording/domain/admin-search-text.js'
import { toAdminDetail, toAdminPage } from './admin-catch-record-view.js'

/**
 * The staff catch-record search and detail use cases (Admin UI Support F-3). Framework-neutral.
 *
 * Authorisation (`catch-record.admin.read`) is enforced at the route by the capability boundary before
 * any of this runs. These use cases are owner-agnostic by design and never reuse the owner-scoped
 * fisher operations; a record that has never been submitted does not exist for staff.
 */

const TEXT_CRITERIA = Object.freeze(['s', 'vessel', 'createdBy', 'adminPort'])
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u
const MONTHS_IN_YEAR = 12

function invalidDateError(field) {
  return new ApplicationError({
    category: 'INVALID_REQUEST',
    code: 'INVALID_DATE',
    message: 'A date filter must be a valid calendar date (YYYY-MM-DD).',
    details: [{ path: field, code: 'INVALID_DATE' }]
  })
}

function searchTermTooShortError(field) {
  return new ApplicationError({
    category: 'INVALID_REQUEST',
    code: 'SEARCH_TERM_TOO_SHORT',
    message: `A search term needs at least ${TRIGRAM_LENGTH} characters unless another filter narrows the search.`,
    details: [
      { path: field, code: 'SEARCH_TERM_TOO_SHORT', min: TRIGRAM_LENGTH }
    ]
  })
}

function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

function isRealCalendarDate(value) {
  const match = ISO_DATE.exec(value)
  if (!match) {
    return false
  }

  const [year, month, day] = match.slice(1).map(Number)
  if (month < 1 || month > MONTHS_IN_YEAR || day < 1) {
    return false
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day <= daysInMonth
}

function assertValidDates(criteria) {
  for (const field of ['tripEndFrom', 'tripEndTo']) {
    if (criteria[field] !== undefined && !isRealCalendarDate(criteria[field])) {
      throw invalidDateError(field)
    }
  }
}

function assertSearchTermsAllowed(criteria) {
  if (hasStructuredFilter(criteria)) {
    return
  }

  for (const field of TEXT_CRITERIA) {
    if (criteria[field] === undefined) {
      continue
    }

    const length = normaliseSearchText(criteria[field]).length
    if (length < TRIGRAM_LENGTH) {
      throw searchTermTooShortError(field)
    }
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.query the Joi-validated query (filters, `page`, `pageSize`, `sort`)
 * @returns {Promise<object>} `{ items, page, pageSize, totalItems, totalPages }`
 * @throws {ApplicationError} `INVALID_DATE`, `SEARCH_TERM_TOO_SHORT`
 */
export async function searchAdminCatchRecords({ db, query }) {
  const { page, pageSize, sort, ...filters } = query
  const criteria = filters

  assertValidDates(criteria)
  assertSearchTermsAllowed(criteria)

  const result = await searchSubmittedCatchRecords(db, {
    criteria,
    sort,
    page,
    pageSize
  })

  return toAdminPage(result, { page, pageSize })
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

  return toAdminDetail({ catchRecord, snapshot, submissionNumber })
}
