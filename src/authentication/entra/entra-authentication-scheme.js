import { safeLog } from '#/common/helpers/logging/safe-log.js'
import { getTraceId } from '@defra/hapi-tracing'

import { tokenFailureCategory } from '#/authorization/security-telemetry.js'
import {
  DEFAULT_STAFF_ROLES_CLAIM,
  extractStaffRoles,
  StaffRolesOutcome
} from '#/authorization/staff-roles-claim.js'
import { entraAuthenticationError } from './authentication-error.js'
import { createAuthenticatedUserContext } from './authenticated-user-context.js'
import { CallerKind } from './entra-tenants.js'

const TOKEN_VALIDATION_EVENT = 'auth.token-validation'
const STAFF_ROLES_EVENT = 'auth.staff-roles'
// Normal outcomes stay at debug; an unusable roles claim on a validated staff token is worth attention
const STAFF_ROLES_LOG_LEVELS = Object.freeze({
  [StaffRolesOutcome.EXTRACTED]: 'debug',
  [StaffRolesOutcome.EMPTY]: 'info',
  [StaffRolesOutcome.MISSING]: 'info'
})

/**
 * Hapi custom authentication scheme backed by the Entra access-token validator. The only trusted input
 * is the standard `Authorization` header. The request pipeline is: validate the token completely, then
 * extract the single configured stable identity claim, then expose the minimal authenticated-user context
 * as the request's credentials (read it with `getAuthenticatedUser`). A failure at either stage stops the
 * request with the generic authentication failure; no context exists for a failed request and nothing
 * falls back to another identity.
 *
 * Every outcome is reported once to the optional security-telemetry sink as a bounded category plus its
 * latency - never the token, header, claims, identifier or signing-key detail. Telemetry cannot change
 * the authentication result.
 *
 * For a staff caller only, the plain role ids are then read from the configured roles claim of the
 * validated token (the User Profile Service is not consulted for staff). The extraction is logged as
 * counts and a bounded outcome - never the role values. A missing or unusable claim yields no roles
 * (authentication still succeeds; authorization then denies).
 *
 * @param {import('@hapi/hapi').Server} _server
 * @param {{ validator: { validate: Function }, userIdClaim: string | null, staffRolesClaim?: string,
 *   telemetry?: { info: Function, warn: Function, debug: Function }, now?: () => number }} options
 */
export function entraAuthenticationScheme(_server, options) {
  const {
    validator,
    userIdClaim,
    staffRolesClaim = DEFAULT_STAFF_ROLES_CLAIM,
    telemetry,
    now = () => performance.now()
  } = options

  const report = (startedAt, outcome, reason, source, detail = reason) => {
    try {
      const durationMs = now() - startedAt
      const message = `Authentication ${outcome}: ${detail} (${Math.round(durationMs)}ms)`
      const fields = {
        event: TOKEN_VALIDATION_EVENT,
        outcome,
        reason,
        correlationId: getTraceId(),
        durationMs
      }
      if (outcome === 'success') {
        telemetry?.debug(fields, message)
      } else if (source === 'dependency' || source === 'internal') {
        telemetry?.warn(fields, message)
      } else {
        // Expected credential failures are not errors and are logged below warning to limit flooding
        telemetry?.info(fields, message)
      }
    } catch {
      // telemetry is never allowed to alter the authentication outcome
    }
  }

  const readStaffRoles = (claims) => {
    safeLog(
      telemetry,
      'debug',
      { event: STAFF_ROLES_EVENT, correlationId: getTraceId() },
      'Extracting staff roles from the access token'
    )
    const extraction = extractStaffRoles(claims, staffRolesClaim)
    const fields = {
      event: STAFF_ROLES_EVENT,
      outcome: extraction.outcome,
      roleSource: 'access-token',
      receivedRoleCount: extraction.receivedRoleCount,
      roleCount: extraction.roles.length,
      rejectedRoleCount: extraction.rejectedRoleCount,
      correlationId: getTraceId()
    }
    const message = `Staff roles ${extraction.outcome}: ${extraction.roles.length} accepted, ${extraction.rejectedRoleCount} rejected of ${extraction.receivedRoleCount} received`
    const level = STAFF_ROLES_LOG_LEVELS[extraction.outcome] ?? 'warn'
    safeLog(telemetry, level, fields, message)
    return extraction.roles
  }

  const reject = (h, startedAt, reason, source) => {
    report(
      startedAt,
      'failure',
      tokenFailureCategory(reason),
      source,
      reason.toLowerCase().replaceAll('_', '-')
    )
    return h.unauthenticated(entraAuthenticationError(reason))
  }

  return {
    authenticate: async (request, h) => {
      const startedAt = now()
      safeLog(
        telemetry,
        'debug',
        { event: TOKEN_VALIDATION_EVENT, correlationId: getTraceId() },
        'Authentication flow started'
      )
      const validation = await validator.validate(request.headers.authorization)
      if (!validation.ok) {
        return reject(h, startedAt, validation.reason, validation.source)
      }

      const kind = validation.kind ?? CallerKind.USER
      const identity = createAuthenticatedUserContext(
        validation.claims,
        userIdClaim,
        kind,
        kind === CallerKind.STAFF ? readStaffRoles(validation.claims) : []
      )
      if (!identity.ok) {
        report(startedAt, 'failure', 'identity-claim', 'credentials')
        return h.unauthenticated(entraAuthenticationError(identity.reason))
      }

      report(startedAt, 'success', 'authenticated', 'credentials')
      return h.authenticated({ credentials: identity.user })
    }
  }
}
