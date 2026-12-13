import {
  buildContainsPredicate,
  normaliseSearchText
} from '#/catch-recording/domain/admin-search-text.js'
import { ADMIN_DISPLAY_STATUSES } from '#/catch-recording/domain/admin-display-status.js'

/**
 * Pure builders for the staff catch-record search (Admin UI Support F-3.1, F-3.6). No driver, framework
 * or I/O: they turn already-validated criteria into a MongoDB filter and sort. Every caller value is only
 * ever used as a *value* (strings, bounded arrays, escaped regex text), never as an operator or field
 * name, so a request can never inject a query operator.
 *
 * Staff search is over every submitted record irrespective of owner; a record that has never been
 * submitted (`numberOfSubmissions` below 1) is never visible.
 */

export const ADMIN_MAX_PAGE_SIZE = 100

/** The staff-visible record predicate: submitted at least once. */
export const SUBMITTED_AT_LEAST_ONCE = Object.freeze({
  numberOfSubmissions: Object.freeze({ $gte: 1 })
})

// Status predicates are plain field comparisons (no `$expr`), so the structured indexes serve them.
const STATUS_PREDICATES = Object.freeze({
  [ADMIN_DISPLAY_STATUSES.AMENDED]: { numberOfSubmissions: { $gt: 1 } },
  [ADMIN_DISPLAY_STATUSES.LATE]: {
    numberOfSubmissions: 1,
    lateSubmission: true
  },
  [ADMIN_DISPLAY_STATUSES.RECEIVED]: {
    numberOfSubmissions: 1,
    lateSubmission: { $ne: true }
  }
})

export const ADMIN_SORT_KEYS = Object.freeze({
  tripEndDate: Object.freeze({ field: 'trip.dateEnded', direction: -1 }),
  reference: Object.freeze({ field: 'catchRecordReference', direction: 1 }),
  vesselName: Object.freeze({ field: 'vessel.nameSnapshot', direction: 1 }),
  createdAt: Object.freeze({ field: 'createdAt', direction: -1 })
})

export const DEFAULT_ADMIN_SORT = 'tripEndDate'

const TIE_BREAKER_FIELD = 'catchRecordReference'

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

function statusPredicateFor(status) {
  const predicate = STATUS_PREDICATES[status]
  if (!predicate) {
    throw new TypeError(`"${String(status)}" is not a supported status`)
  }

  return structuredClone(predicate)
}

function statusClause(statuses) {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return null
  }

  return { $or: statuses.map(statusPredicateFor) }
}

function channelClause(channels) {
  if (!Array.isArray(channels) || channels.length === 0) {
    return null
  }

  if (!channels.every(isNonEmptyString)) {
    throw new TypeError('"channel" values must be non-empty strings')
  }

  return { channel: { $in: [...channels] } }
}

function tripEndClause({ tripEndFrom, tripEndTo }) {
  const range = {}
  if (isNonEmptyString(tripEndFrom)) {
    range.$gte = tripEndFrom
  }
  if (isNonEmptyString(tripEndTo)) {
    range.$lte = tripEndTo
  }

  return Object.keys(range).length > 0 ? { 'trip.dateEnded': range } : null
}

function exactClause(field, value) {
  if (value === undefined) {
    return null
  }

  if (!isNonEmptyString(value)) {
    throw new TypeError(`"${field}" must be a non-empty string`)
  }

  return { [field]: value }
}

/**
 * Free text `s`: contains on the combined search text, or a status label that contains the term.
 */
function freeTextClause(term) {
  const text = buildContainsPredicate('search', term)
  if (!text) {
    return null
  }

  const normalised = normaliseSearchText(term)
  const labelClauses = Object.values(ADMIN_DISPLAY_STATUSES)
    .filter((label) => label.includes(normalised))
    .map(statusPredicateFor)

  return labelClauses.length === 0 ? text : { $or: [text, ...labelClauses] }
}

/**
 * Whether any structured (index-served) narrowing filter is present - the condition under which a
 * text term shorter than three characters is acceptable (F-3.6).
 *
 * @param {object} criteria
 * @returns {boolean}
 */
export function hasStructuredFilter(criteria) {
  return Boolean(
    criteria.tripEndFrom ||
    criteria.tripEndTo ||
    criteria.vesselId ||
    criteria.createdByUserId ||
    criteria.channel?.length > 0 ||
    criteria.status?.length > 0
  )
}

/**
 * @param {object} criteria validated search criteria
 * @returns {object} the MongoDB filter
 */
export function buildAdminSearchFilter(criteria) {
  const clauses = [
    SUBMITTED_AT_LEAST_ONCE,
    tripEndClause(criteria),
    exactClause('vessel.id', criteria.vesselId),
    exactClause('createdBySnapshot.userId', criteria.createdByUserId),
    channelClause(criteria.channel),
    statusClause(criteria.status),
    criteria.s === undefined ? null : freeTextClause(criteria.s),
    criteria.vessel === undefined
      ? null
      : buildContainsPredicate('vesselSearch', criteria.vessel),
    criteria.createdBy === undefined
      ? null
      : buildContainsPredicate('creatorSearch', criteria.createdBy),
    criteria.adminPort === undefined
      ? null
      : buildContainsPredicate('adminPortSearch', criteria.adminPort)
  ].filter(Boolean)

  return { $and: clauses.map((clause) => structuredClone(clause)) }
}

/**
 * Parses the `sort` query value. A leading `-` reverses the whole ordering (primary key and tie-breaker
 * together) so one index can serve it by being walked backwards.
 *
 * @param {string} [sort]
 * @returns {{ key: string, reverse: boolean }|null} `null` for an unsupported value
 */
export function parseAdminSort(sort = DEFAULT_ADMIN_SORT) {
  const reverse = sort.startsWith('-')
  const key = reverse ? sort.slice(1) : sort

  return Object.hasOwn(ADMIN_SORT_KEYS, key) ? { key, reverse } : null
}

/**
 * @param {string} [sort]
 * @returns {Record<string, 1|-1>} the deterministic MongoDB sort (ties broken by reference)
 */
export function buildAdminSort(sort = DEFAULT_ADMIN_SORT) {
  const parsed = parseAdminSort(sort)
  if (!parsed) {
    throw new TypeError(`"${String(sort)}" is not a supported sort`)
  }

  const { field, direction } = ADMIN_SORT_KEYS[parsed.key]
  const flip = parsed.reverse ? -1 : 1
  const spec = { [field]: direction * flip }
  if (field !== TIE_BREAKER_FIELD) {
    spec[TIE_BREAKER_FIELD] = flip
  }

  return spec
}
