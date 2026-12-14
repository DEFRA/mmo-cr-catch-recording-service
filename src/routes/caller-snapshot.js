import { getCapabilityDecision } from '#/plugins/capability-enforcement.js'

/**
 * The trusted facts about the caller that the record metadata snapshots need (Admin UI Support F-2): the
 * validated client registration, the published display name and role label, and the caller's granted
 * `[vessel]--[role]` assignments. Built only from the validated authentication context and the
 * capability decision made for this request - never from the request body, query, parameters or headers.
 *
 * @param {import('@hapi/hapi').Request} request
 * @returns {Readonly<{ clientId: string|null, displayName: string|null, roleName: string|null,
 *   grantedRoles: ReadonlyArray<{ vesselId: string, roleId: string }> }>}
 */
export function getCallerSnapshot(request) {
  const decision = getCapabilityDecision(request)

  return Object.freeze({
    clientId: request.auth?.credentials?.clientId ?? null,
    displayName: decision?.principal?.displayName ?? null,
    roleName: decision?.principal?.roleName ?? null,
    grantedRoles: decision?.grantedRoles ?? Object.freeze([])
  })
}
