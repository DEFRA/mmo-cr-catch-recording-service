/**
 * Pure derivations for the Admin UI Support record metadata (F-2): creator and actor snapshots, the
 * amendment object, the retained-catch flag, and the once-only late-submission rule. No framework, clock
 * or I/O dependency - every timestamp and configuration value is supplied by the caller.
 */

export const ACTOR_KINDS = Object.freeze({
  USER: 'user',
  STAFF: 'staff',
  SYSTEM: 'system'
})

const VESSEL_ROLE_LABELS = Object.freeze({
  owner: 'Owner (Nominee)',
  skipper: 'Skipper (Master)'
})
const VESSEL_ROLE_LABEL_VALUES = Object.freeze(
  Object.values(VESSEL_ROLE_LABELS)
)
const MILLISECONDS_PER_DAY = 86_400_000
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/

const textOrNull = (value) =>
  typeof value === 'string' && value.length > 0 ? value : null

/**
 * The caller's link to a vessel: `Owner (Nominee)` or `Skipper (Master)`, derived from the caller's
 * `<vessel>--<role>` assignment for exactly that vessel; `null` when it cannot be established.
 *
 * @param {Object} input
 * @param {string} input.vesselId
 * @param {ReadonlyArray<{ vesselId: string, roleId: string }>} [input.grantedRoles]
 * @param {string|null} [input.roleName] the published principal role label, used only when it is
 *   already one of the two approved labels
 * @returns {string|null}
 */
export function deriveVesselRole({ vesselId, grantedRoles = [], roleName }) {
  for (const role of grantedRoles) {
    const label =
      role.vesselId === vesselId
        ? VESSEL_ROLE_LABELS[role.roleId.toLowerCase()]
        : undefined
    if (label) {
      return label
    }
  }

  return VESSEL_ROLE_LABEL_VALUES.includes(roleName) ? roleName : null
}

/**
 * The actor snapshot of the authenticated caller acting on a record for a vessel: the caller's kind, id,
 * published display name and (for a user) their role on that vessel. Built only from trusted values.
 *
 * @param {Object} input
 * @param {{ userId: string, kind?: string }} input.authenticationContext
 * @param {{ displayName?: string|null, roleName?: string|null,
 *   grantedRoles?: ReadonlyArray<{ vesselId: string, roleId: string }> }} [input.callerSnapshot]
 * @param {string} input.vesselId
 */
export function buildCallerActor({
  authenticationContext,
  callerSnapshot = {},
  vesselId
}) {
  const kind =
    authenticationContext.kind === ACTOR_KINDS.STAFF
      ? ACTOR_KINDS.STAFF
      : ACTOR_KINDS.USER

  return buildActor({
    kind,
    id: authenticationContext.userId,
    displayName: callerSnapshot.displayName,
    role:
      kind === ACTOR_KINDS.USER
        ? deriveVesselRole({
            vesselId,
            grantedRoles: callerSnapshot.grantedRoles,
            roleName: callerSnapshot.roleName
          })
        : textOrNull(callerSnapshot.roleName)
  })
}

/**
 * @param {{ userId: string, displayName?: string|null, vesselRole?: string|null }} input
 * @returns {Readonly<{ userId: string, displayName: string|null, vesselRole: string|null }>}
 */
export function buildCreatedBySnapshot({ userId, displayName, vesselRole }) {
  return Object.freeze({
    userId,
    displayName: textOrNull(displayName),
    vesselRole: textOrNull(vesselRole)
  })
}

/**
 * @param {{ kind: string, id: string, displayName?: string|null, role?: string|null }} input
 * @returns {Readonly<{ kind: string, id: string, displayName: string|null, role: string|null }>}
 */
export function buildActor({ kind, id, displayName, role }) {
  return Object.freeze({
    kind,
    id,
    displayName: textOrNull(displayName),
    role: textOrNull(role)
  })
}

/**
 * The amendment object built at edit-start (F-2.4).
 *
 * @param {{ reason: string, amendedBy: object, amendedAt: string }} input
 */
export function buildAmendment({ reason, amendedBy, amendedAt }) {
  return Object.freeze({ reason, amendedBy, amendedAt })
}

function hasRetainedWeight(entries) {
  return (
    Array.isArray(entries) &&
    entries.some((entry) => Number(entry?.weightAboveMinimumKg) > 0)
  )
}

/**
 * True when any species entry (a gear's `speciesCaught` or the root `speciesNotLanded`) has
 * `weightAboveMinimumKg > 0`. Derived at each submission from the record being submitted.
 *
 * @param {{ gears?: Array<{ speciesCaught?: unknown[] }>, speciesNotLanded?: unknown[] }} catchRecord
 * @returns {boolean}
 */
export function deriveRetainedCatch(catchRecord) {
  const gears = Array.isArray(catchRecord?.gears) ? catchRecord.gears : []

  return (
    gears.some((gear) => hasRetainedWeight(gear?.speciesCaught)) ||
    hasRetainedWeight(catchRecord?.speciesNotLanded)
  )
}

function toUtcDay(isoDate) {
  const match = ISO_DATE_PREFIX.exec(isoDate ?? '')
  const [, year, month, day] = match ?? []
  return match ? Date.UTC(Number(year), Number(month) - 1, Number(day)) : null
}

/**
 * The once-only late-submission rule (F-2.6): late when the calendar date of the first submission is more
 * than `thresholdDays` whole days after the trip end date. With no threshold configured, or when either
 * date is not usable, a record is never late.
 *
 * @param {Object} input
 * @param {string|undefined|null} input.tripEndDate the stored `trip.dateEnded` (ISO date)
 * @param {string} input.receivedDate the submission calendar date in the business timezone (`YYYY-MM-DD`)
 * @param {number|null|undefined} input.thresholdDays configured `LATE_SUBMISSION_THRESHOLD_DAYS`
 * @returns {boolean}
 */
export function calculateLateSubmission({
  tripEndDate,
  receivedDate,
  thresholdDays
}) {
  if (!Number.isInteger(thresholdDays) || thresholdDays < 0) {
    return false
  }

  const tripEnd = toUtcDay(tripEndDate)
  const received = toUtcDay(receivedDate)
  if (tripEnd === null || received === null) {
    return false
  }

  return (received - tripEnd) / MILLISECONDS_PER_DAY > thresholdDays
}

/**
 * One `submissions[]` entry (F-2.4).
 *
 * @param {Object} input
 * @param {number} input.number
 * @param {string} input.submittedAt
 * @param {string} input.receivedAt
 * @param {object} input.actor
 * @param {string|null} input.channel
 * @param {object|null} input.amendment
 * @param {boolean} input.lateSubmission
 */
export function buildSubmissionEntry({
  number,
  submittedAt,
  receivedAt,
  actor,
  channel,
  amendment,
  lateSubmission
}) {
  return {
    number,
    submittedAt,
    receivedAt,
    actor,
    channel,
    amendment,
    lateSubmission
  }
}
