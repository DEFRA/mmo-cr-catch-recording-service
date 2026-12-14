/**
 * Pure builders for the staff catch-entry search (Admin UI Support F-8.2, F-8.5). No driver, framework or
 * I/O. Every caller value is used only as a *value* (numbers, bounded arrays of strings), never as an
 * operator or field name, so a request can never inject a query operator.
 *
 * Contains-style filters (species, gear type, ports, admin port) are resolved to exact `$in` lists against
 * a cached vocabulary before they reach this module; `vessel` and `s` arrive as a bounded list of record
 * ids. Nothing here scans or unwinds anything.
 */

export const CATCH_ENTRY_MAX_PAGE_SIZE = 100

/** The bound on any `$in` list built from a text filter (record ids and vocabulary matches). */
export const CATCH_ENTRY_MAX_RESOLVED_VALUES = 5000

export const CATCH_ENTRY_SORT_KEYS = Object.freeze({
  tripEndDate: 'tripEndDate',
  reference: 'reference',
  vesselName: 'vessel.name',
  species: 'species.name',
  gearType: 'gear.name',
  weightKg: 'weightKg'
})

export const DEFAULT_CATCH_ENTRY_SORT = '-tripEndDate'

const SORT_TIE_BREAKERS = Object.freeze([
  'reference',
  'gearSequence',
  'species.name',
  '_id'
])

function inClause(field, values) {
  return values === undefined ? null : { [field]: { $in: [...values] } }
}

function rangeClause(field, { min, max }) {
  const range = {}
  if (min !== undefined) {
    range.$gte = min
  }
  if (max !== undefined) {
    range.$lte = max
  }

  return Object.keys(range).length > 0 ? { [field]: range } : null
}

/**
 * @param {{ tripEndFrom?: string, tripEndTo?: string, weightMin?: number, weightMax?: number,
 *   recordIds?: ReadonlyArray<string>, speciesCodes?: ReadonlyArray<string>,
 *   gearIds?: ReadonlyArray<string>, portCodes?: ReadonlyArray<string>,
 *   adminPortCodes?: ReadonlyArray<string> }} criteria resolved, validated criteria
 * @returns {object} the MongoDB filter (`{}` matches every entry)
 */
export function buildCatchEntryFilter(criteria) {
  const clauses = [
    rangeClause('tripEndDate', {
      min: criteria.tripEndFrom,
      max: criteria.tripEndTo
    }),
    rangeClause('weightKg', {
      min: criteria.weightMin,
      max: criteria.weightMax
    }),
    inClause('recordId', criteria.recordIds),
    inClause('species.faoCode', criteria.speciesCodes),
    inClause('gear.id', criteria.gearIds),
    inClause('adminPort.code', criteria.adminPortCodes),
    criteria.portCodes === undefined
      ? null
      : {
          $or: [
            inClause('departurePort.code', criteria.portCodes),
            inClause('returnPort.code', criteria.portCodes)
          ]
        }
  ].filter(Boolean)

  return clauses.length === 0 ? {} : { $and: clauses }
}

/**
 * Parses `sort`: `key` ascending, `-key` descending.
 *
 * @param {string} [sort]
 * @returns {{ key: string, descending: boolean }|null} `null` for an unsupported value
 */
export function parseCatchEntrySort(sort = DEFAULT_CATCH_ENTRY_SORT) {
  const descending = sort.startsWith('-')
  const key = descending ? sort.slice(1) : sort

  return Object.hasOwn(CATCH_ENTRY_SORT_KEYS, key) ? { key, descending } : null
}

/**
 * The deterministic MongoDB sort: the primary key, then reference, gear sequence, species name and `_id`
 * ascending. An ascending trip end date flips the whole ordering so the one compound index is walked
 * backwards instead of sorting in memory.
 *
 * @param {string} [sort]
 * @returns {Record<string, 1|-1>}
 */
export function buildCatchEntrySort(sort = DEFAULT_CATCH_ENTRY_SORT) {
  const parsed = parseCatchEntrySort(sort)
  if (!parsed) {
    throw new TypeError(`"${String(sort)}" is not a supported sort`)
  }

  const field = CATCH_ENTRY_SORT_KEYS[parsed.key]
  const primaryDirection = parsed.descending ? -1 : 1
  const tieDirection = parsed.key === 'tripEndDate' ? -primaryDirection : 1

  const spec = { [field]: primaryDirection }
  for (const tieBreaker of SORT_TIE_BREAKERS) {
    if (tieBreaker !== field) {
      spec[tieBreaker] = tieDirection
    }
  }

  return spec
}
