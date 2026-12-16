import { vi } from 'vitest'

import { createAuthenticatedUserContext } from '#/authentication/entra/authenticated-user-context.js'
import { AdminCapability, Capability } from './capabilities.js'
import {
  AuthorizationOutcome,
  createCapabilityAuthorizer,
  DenialReason
} from './capability-authorizer.js'
import { createUserRoleCache } from './user-role-cache.js'
import { SnapshotState } from './role-definitions-cache.js'

const SUBJECT = '0a1b2c3d-0000-4000-8000-00000000000a'
const staffWith = (...roles) =>
  createAuthenticatedUserContext({ oid: SUBJECT }, 'oid', 'staff', roles).user
const staff = staffWith('HelplineTeam')
const fisher = createAuthenticatedUserContext(
  { oid: SUBJECT },
  'oid',
  'user'
).user

// A staff role that (wrongly or maliciously) also carries fisher capabilities, and a fisher role that
// carries admin capabilities: neither kind may exercise the other's operations
const DEFINITIONS = Object.freeze({
  serviceId: 'catch-recording',
  definitionsVersion: '7',
  updatedAt: null,
  roles: Object.freeze([
    {
      roleId: 'HelplineTeam',
      capabilityIds: Object.freeze([
        'catch-record.admin.read',
        'catch-record.admin.amend',
        'catch-record.read'
      ])
    },
    {
      roleId: 'Owner',
      capabilityIds: Object.freeze([
        'catch-record.read',
        'catch-record.admin.read'
      ])
    },
    { roleId: 'Observer', capabilityIds: Object.freeze([]) }
  ])
})

function createHarness(roleIds = []) {
  const userRoleCache = {
    getUserRoles: vi.fn(async () => ({
      ok: true,
      value: { userId: SUBJECT, definitionsVersion: '7', roleIds },
      cacheState: 'hit'
    }))
  }
  const roleDefinitionsCache = {
    getRoleDefinitions: vi.fn(async () => ({
      ok: true,
      snapshot: DEFINITIONS,
      freshness: SnapshotState.FRESH,
      cacheState: 'hit'
    }))
  }
  const authorizer = createCapabilityAuthorizer({
    userRoleCache,
    roleDefinitionsCache,
    logger: { debug: vi.fn(), warn: vi.fn() }
  })

  return { authorizer, userRoleCache, roleDefinitionsCache }
}

describe('#createCapabilityAuthorizer for staff callers', () => {
  test('Should allow a staff caller a granted admin capability from the token roles, without a User Profile lookup', async () => {
    const { authorizer, userRoleCache } = createHarness()

    const decision = await authorizer.authorize(staff, AdminCapability.READ)

    expect(decision).toMatchObject({
      outcome: AuthorizationOutcome.ALLOWED,
      callerKind: 'staff',
      roleSource: 'access-token'
    })
    expect(decision.grantedVesselIds).toEqual([])
    expect(userRoleCache.getUserRoles).not.toHaveBeenCalled()
  })

  test('Should deny a staff caller with no token roles without loading role definitions', async () => {
    const { authorizer, roleDefinitionsCache } = createHarness()

    await expect(
      authorizer.authorize(staffWith(), AdminCapability.READ)
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.DENIED,
      reason: DenialReason.NO_ASSIGNED_ROLES,
      roleSource: 'access-token'
    })
    expect(roleDefinitionsCache.getRoleDefinitions).not.toHaveBeenCalled()
  })

  test('Should treat a vessel-scoped role as an unknown staff role', async () => {
    const { authorizer } = createHarness()

    await expect(
      authorizer.authorize(
        staffWith('admin--HelplineTeam'),
        AdminCapability.READ
      )
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.DENIED,
      reason: DenialReason.ALL_ASSIGNED_ROLES_UNKNOWN
    })
  })

  test('Should allow when any one of several token roles grants the capability', async () => {
    const { authorizer } = createHarness()

    await expect(
      authorizer.authorize(
        staffWith('Unknown', 'Observer', 'HelplineTeam'),
        AdminCapability.AMEND
      )
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.ALLOWED,
      unknownRoleCount: 1
    })
  })

  test('Should ignore a vessel supplied for a staff caller: staff are never vessel scoped', async () => {
    const { authorizer } = createHarness()

    const decision = await authorizer.authorize(staff, AdminCapability.AMEND, {
      vesselId: 'SOME-OTHER-VESSEL'
    })

    expect(decision.outcome).toBe(AuthorizationOutcome.ALLOWED)
  })

  test('Should deny a staff caller an admin capability that no role definition grants', async () => {
    const { authorizer } = createHarness()

    await expect(
      authorizer.authorize(staff, AdminCapability.EXPORT)
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.DENIED,
      reason: DenialReason.REQUIRED_CAPABILITY_UNKNOWN
    })
  })

  test('Should deny a staff caller whose assigned roles are all unrecognised, failing closed', async () => {
    const { authorizer } = createHarness()

    await expect(
      authorizer.authorize(
        staffWith('UnknownRole', 'AnotherUnknown'),
        AdminCapability.READ
      )
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.DENIED,
      reason: DenialReason.ALL_ASSIGNED_ROLES_UNKNOWN
    })
  })

  test('Should deny a staff caller with a known role that does not grant the capability', async () => {
    const { authorizer } = createHarness()

    await expect(
      authorizer.authorize(staffWith('Observer'), AdminCapability.READ)
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.DENIED,
      reason: DenialReason.CAPABILITY_NOT_GRANTED
    })
  })

  test('Should deny a staff caller every fisher capability even when a role grants it, without a role lookup', async () => {
    const { authorizer, userRoleCache } = createHarness()

    for (const capability of Object.values(Capability)) {
      await expect(
        authorizer.authorize(staff, capability)
      ).resolves.toMatchObject({
        outcome: AuthorizationOutcome.DENIED,
        reason: DenialReason.CALLER_KIND_NOT_PERMITTED
      })
    }
    expect(userRoleCache.getUserRoles).not.toHaveBeenCalled()
  })

  test('Should deny a fisher caller every admin capability even when a role grants it, without a role lookup', async () => {
    const { authorizer, userRoleCache } = createHarness(['VRO5--Owner'])

    for (const capability of Object.values(AdminCapability)) {
      await expect(
        authorizer.authorize(fisher, capability)
      ).resolves.toMatchObject({
        outcome: AuthorizationOutcome.DENIED,
        reason: DenialReason.CALLER_KIND_NOT_PERMITTED
      })
    }
    expect(userRoleCache.getUserRoles).not.toHaveBeenCalled()
  })

  test('Should keep fisher vessel scoping unchanged', async () => {
    const { authorizer } = createHarness(['VRO5--Owner'])

    await expect(
      authorizer.authorize(fisher, Capability.READ, { vesselId: 'VRO5' })
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.ALLOWED,
      callerKind: 'user',
      grantedVesselIds: ['VRO5']
    })
    await expect(
      authorizer.authorize(fisher, Capability.READ, { vesselId: 'OTHER' })
    ).resolves.toMatchObject({
      outcome: AuthorizationOutcome.DENIED,
      reason: DenialReason.CAPABILITY_NOT_GRANTED
    })
  })
})

describe('#createUserRoleCache across caller kinds', () => {
  test('Should never share cached roles between a staff and a user caller with the same subject', async () => {
    const getUserRoles = vi.fn(async (caller) => ({
      ok: true,
      body: {
        schemaVersion: '1.0',
        definitionsVersion: '1',
        userId: caller.userId,
        roles: caller.kind === 'staff' ? ['admin--HelplineTeam'] : []
      }
    }))
    const cache = createUserRoleCache({
      userProfileClient: { getUserRoles },
      ttlSeconds: 300,
      maximumEntries: 10,
      now: () => 1000
    })

    const asStaff = await cache.getUserRoles(staff)
    const asFisher = await cache.getUserRoles(fisher)
    const staffAgain = await cache.getUserRoles(staff)

    expect(asStaff.value.roleIds).toEqual(['admin--HelplineTeam'])
    expect(asFisher.value.roleIds).toEqual([])
    expect(staffAgain.cacheState).toBe('hit')
    expect(getUserRoles).toHaveBeenCalledTimes(2)
  })
})
