import { isValidIdentifier } from './authorization-response-validator.js'

export const DEFAULT_STAFF_ROLES_CLAIM = 'roles'
export const MAXIMUM_STAFF_ROLES = 100

export const StaffRolesOutcome = Object.freeze({
  EXTRACTED: 'extracted',
  EMPTY: 'empty',
  MISSING: 'missing',
  INVALID_TYPE: 'invalid-type',
  TOO_MANY: 'too-many',
  NO_VALID_ROLES: 'no-valid-roles',
  NOT_CONFIGURED: 'not-configured'
})

const result = (outcome, roles, receivedRoleCount, rejectedRoleCount) =>
  Object.freeze({
    outcome,
    roles: Object.freeze(roles),
    receivedRoleCount,
    rejectedRoleCount
  })

function readClaim(claims, claimName) {
  return claims !== null &&
    typeof claims === 'object' &&
    Object.hasOwn(claims, claimName)
    ? claims[claimName]
    : undefined
}

/**
 * Reads the staff caller's plain role ids (no vessel part) from the claims of a fully validated access
 * token. Fails closed: a missing, non-array or oversized claim yields no roles, and every entry that is
 * not a valid role identifier (type, length, character set) is dropped, never repaired. Duplicates are
 * removed. No role value is ever returned in a diagnostic - only counts and a bounded outcome.
 *
 * @param {unknown} claims validated token claims
 * @param {string | undefined | null} claimName the configured staff roles claim
 * @returns {Readonly<{ outcome: string, roles: ReadonlyArray<string>, receivedRoleCount: number,
 *   rejectedRoleCount: number }>}
 */
export function extractStaffRoles(claims, claimName) {
  if (typeof claimName !== 'string' || claimName.length === 0) {
    return result(StaffRolesOutcome.NOT_CONFIGURED, [], 0, 0)
  }

  const value = readClaim(claims, claimName)
  if (value === undefined || value === null) {
    return result(StaffRolesOutcome.MISSING, [], 0, 0)
  }
  if (!Array.isArray(value)) {
    return result(StaffRolesOutcome.INVALID_TYPE, [], 0, 0)
  }
  if (value.length > MAXIMUM_STAFF_ROLES) {
    return result(StaffRolesOutcome.TOO_MANY, [], value.length, value.length)
  }

  if (value.length === 0) {
    return result(StaffRolesOutcome.EMPTY, [], 0, 0)
  }

  const valid = value.filter(isValidIdentifier)
  const roles = [...new Set(valid)]

  return result(
    roles.length > 0
      ? StaffRolesOutcome.EXTRACTED
      : StaffRolesOutcome.NO_VALID_ROLES,
    roles,
    value.length,
    value.length - valid.length
  )
}
