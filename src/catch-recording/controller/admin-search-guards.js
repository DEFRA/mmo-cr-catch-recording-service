import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import {
  TRIGRAM_LENGTH,
  normaliseSearchText
} from '#/catch-recording/domain/admin-search-text.js'

/**
 * Input rules shared by the staff catch-record and catch-entry searches (Admin UI Support F-3.1, F-3.6).
 * Framework-neutral.
 */

const TEXT_CRITERIA = Object.freeze(['s', 'vessel', 'createdBy', 'adminPort'])
const DATE_CRITERIA = Object.freeze(['tripEndFrom', 'tripEndTo'])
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

/**
 * @param {object} criteria
 * @throws {ApplicationError} `INVALID_DATE` for a `tripEndFrom`/`tripEndTo` that is not a real date
 */
export function assertValidDates(criteria) {
  for (const field of DATE_CRITERIA) {
    if (criteria[field] !== undefined && !isRealCalendarDate(criteria[field])) {
      throw invalidDateError(field)
    }
  }
}

/**
 * A text term under three characters cannot use the trigram index, so it is accepted only when another
 * (index-served) filter narrows the search.
 *
 * @param {object} criteria
 * @param {boolean} hasNarrowingFilter whether such a filter is present
 * @param {ReadonlyArray<string>} [fields] the text criteria to check
 * @throws {ApplicationError} `SEARCH_TERM_TOO_SHORT`
 */
export function assertSearchTermsAllowed(
  criteria,
  hasNarrowingFilter,
  fields = TEXT_CRITERIA
) {
  if (hasNarrowingFilter) {
    return
  }

  for (const field of fields) {
    if (criteria[field] === undefined) {
      continue
    }

    if (normaliseSearchText(criteria[field]).length < TRIGRAM_LENGTH) {
      throw searchTermTooShortError(field)
    }
  }
}
