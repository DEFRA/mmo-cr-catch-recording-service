import Hapi from '@hapi/hapi'

import { errorMapping } from '#/plugins/error-mapping.js'
import { capabilityAuthorizer } from '#/plugins/capability-authorizer.js'
import { capabilityEnforcement } from '#/plugins/capability-enforcement.js'
import { entraAuthentication } from '#/plugins/entra-authentication.js'
import { entraSigningKeys } from '#/plugins/entra-signing-keys.js'
import { roleDefinitionsCache } from '#/plugins/role-definitions-cache.js'
import { userProfile } from '#/plugins/user-profile-client.js'
import { userRoleCache } from '#/plugins/user-role-cache.js'
import { AdminCapability, Capability } from './capabilities.js'
import { protectedRoute } from './protected-route.js'
import {
  createFetchStub,
  createTestSigningKey,
  signTestToken,
  TEST_AUDIENCE,
  TEST_ISSUER,
  TEST_JWKS_URI,
  TEST_METADATA_URL
} from '#/authentication/entra/entra-test-fixtures.js'

const STAFF_ISSUER = 'https://login.workforce.test.invalid/staff-tenant/v2.0'
const STAFF_AUDIENCE = 'api://catch-recording-staff-test'
const STAFF_METADATA_URL = `${STAFF_ISSUER}/.well-known/openid-configuration`
const STAFF_JWKS_URI = 'https://login.workforce.test.invalid/staff-tenant/keys'

const ROLES_URL =
  'https://user-profile.test.invalid/users/{entraObjectId}/roles'
const DEFINITIONS_URL =
  'https://user-profile.test.invalid/roles-definitions/services/catch-recording'
const rolesUrl = (subject) => ROLES_URL.replace('{entraObjectId}', subject)

const HELPLINE = 'staff-helpline'
const NO_ROLES = 'staff-without-roles'
const FISHER = 'fisher-owner'

const STAFF_ROLES = { [HELPLINE]: ['HelplineTeam'], [NO_ROLES]: [] }

const entra = {
  userIssuer: TEST_ISSUER,
  userAudience: TEST_AUDIENCE,
  userOidcMetadataUrl: TEST_METADATA_URL,
  staffIssuer: STAFF_ISSUER,
  staffAudience: STAFF_AUDIENCE,
  staffOidcMetadataUrl: STAFF_METADATA_URL,
  allowedAlgorithms: ['RS256'],
  userIdClaim: 'oid',
  metadataRefreshIntervalSeconds: 3600,
  minimumRefreshIntervalSeconds: 60,
  requestTimeoutMs: 1000
}

const body = (json) => () => ({
  json,
  headers: { 'content-type': 'application/json' }
})
async function createServer({ withStaffTenant = true } = {}) {
  const userKey = await createTestSigningKey('user-kid')
  const staffKey = await createTestSigningKey('staff-kid')
  const fetchFn = createFetchStub({
    [TEST_METADATA_URL]: {
      json: { issuer: TEST_ISSUER, jwks_uri: TEST_JWKS_URI }
    },
    [TEST_JWKS_URI]: { json: { keys: [userKey.publicJwk] } },
    [STAFF_METADATA_URL]: {
      json: { issuer: STAFF_ISSUER, jwks_uri: STAFF_JWKS_URI }
    },
    [STAFF_JWKS_URI]: { json: { keys: [staffKey.publicJwk] } },
    [DEFINITIONS_URL]: body({
      schemaVersion: '1.0',
      definitionsVersion: '1',
      serviceId: 'catch-recording',
      roles: [
        {
          roleId: 'HelplineTeam',
          // a staff role that also (wrongly) carries a fisher capability
          capabilityIds: [
            'catch-record.admin.read',
            'catch-record.admin.amend',
            'catch-record.read'
          ]
        },
        {
          roleId: 'Owner',
          // a fisher role that also (wrongly) carries an admin capability
          capabilityIds: ['catch-record.read', 'catch-record.admin.read']
        }
      ]
    }),
    [rolesUrl(FISHER)]: body({
      schemaVersion: '1.0',
      definitionsVersion: '1',
      userId: FISHER,
      roles: ['VRO5--Owner']
    })
  })

  const entraConfig = withStaffTenant
    ? entra
    : {
        ...entra,
        staffIssuer: null,
        staffAudience: null,
        staffOidcMetadataUrl: null
      }
  const server = Hapi.server()
  server.logger = { warn: () => {}, debug: () => {} }
  await server.register([
    errorMapping,
    { plugin: entraSigningKeys, options: { entra: entraConfig, fetchFn } },
    { plugin: entraAuthentication, options: { entra: entraConfig } },
    {
      plugin: userProfile,
      options: {
        userRolesUrlTemplate: ROLES_URL,
        roleDefinitionsUrl: DEFINITIONS_URL,
        userProfileRequestTimeoutMs: 1000,
        userProfileRetryCount: 0,
        userProfileRetryDelayMs: 0,
        tracingHeader: 'x-cdp-request-id',
        fetchFn
      }
    },
    { plugin: userRoleCache, options: { ttlSeconds: 300, maximumEntries: 10 } },
    {
      plugin: roleDefinitionsCache,
      options: {
        serviceId: 'catch-recording',
        ttlSeconds: 60,
        maximumStaleSeconds: 300
      }
    },
    capabilityAuthorizer,
    capabilityEnforcement
  ])
  server.route([
    {
      method: 'GET',
      path: '/v1/admin/probe',
      options: protectedRoute({ capability: AdminCapability.READ }),
      handler: () => ({ ok: 'admin-read' })
    },
    {
      method: 'POST',
      path: '/v1/admin/amend-probe',
      options: protectedRoute({ capability: AdminCapability.AMEND }),
      handler: () => ({ ok: 'admin-amend' })
    },
    {
      method: 'GET',
      path: '/v1/admin/export-probe',
      options: protectedRoute({ capability: AdminCapability.EXPORT }),
      handler: () => ({ ok: 'admin-export' })
    },
    {
      method: 'GET',
      path: '/v1/fisher-probe',
      options: protectedRoute({ capability: Capability.READ }),
      handler: () => ({ ok: 'fisher-read' })
    }
  ])
  await server.initialize()

  // Staff roles are read from the token itself (plain role ids); the User Profile Service is not asked
  const staffToken = (oid, roles = STAFF_ROLES[oid]) =>
    signTestToken(staffKey, {
      claims: {
        iss: STAFF_ISSUER,
        aud: STAFF_AUDIENCE,
        oid,
        ...(roles !== undefined && { roles })
      }
    })
  const fisherToken = (oid) => signTestToken(userKey, { claims: { oid } })
  const call = (token, url = '/v1/admin/probe', method = 'GET') =>
    server.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {}
    })

  return { server, staffToken, fisherToken, call, fetchFn }
}

describe('staff access to admin capabilities (PRD F-1)', () => {
  let harness

  afterEach(async () => {
    await harness.server.stop({ timeout: 0 })
  })

  test('AC-1.1 Should let a staff token holding catch-record.admin.read reach an admin route', async () => {
    harness = await createServer()

    const response = await harness.call(await harness.staffToken(HELPLINE))

    expect(response.statusCode).toBe(200)
    expect(response.result).toEqual({ ok: 'admin-read' })
  })

  test('AC-1.2 Should return 403 to a fisher token on an admin route even if the fisher role lists the capability', async () => {
    harness = await createServer()

    const response = await harness.call(await harness.fisherToken(FISHER))

    expect(response.statusCode).toBe(403)
  })

  test('AC-1.4 Should return 401 for a token from an unlisted issuer', async () => {
    harness = await createServer()
    const key = await createTestSigningKey('other-kid')
    const token = await signTestToken(key, {
      claims: { iss: 'https://login.other.test.invalid/v2.0' }
    })

    const response = await harness.call(token)

    expect(response.statusCode).toBe(401)
    expect(harness.fetchFn.calls).toHaveLength(0)
  })

  test('Should return 403 to a staff caller lacking the specific admin capability', async () => {
    harness = await createServer()
    const token = await harness.staffToken(HELPLINE)

    const response = await harness.call(token, '/v1/admin/export-probe')

    expect(response.statusCode).toBe(403)
  })

  test('Should return 403 to a staff caller with no assigned roles', async () => {
    harness = await createServer()

    const response = await harness.call(await harness.staffToken(NO_ROLES))

    expect(response.statusCode).toBe(403)
  })

  test('Should allow a second admin capability granted by the same staff role', async () => {
    harness = await createServer()

    const response = await harness.call(
      await harness.staffToken(HELPLINE),
      '/v1/admin/amend-probe',
      'POST'
    )

    expect(response.statusCode).toBe(200)
  })

  test('Should return 403 to a staff caller on a fisher route even when its role grants the fisher capability', async () => {
    harness = await createServer()

    const response = await harness.call(
      await harness.staffToken(HELPLINE),
      '/v1/fisher-probe'
    )

    expect(response.statusCode).toBe(403)
  })

  test('Should keep a fisher token working on a fisher route', async () => {
    harness = await createServer()

    const response = await harness.call(
      await harness.fisherToken(FISHER),
      '/v1/fisher-probe'
    )

    expect(response.statusCode).toBe(200)
  })

  test('Should return 401 on every admin route when no staff tenant is configured', async () => {
    harness = await createServer({ withStaffTenant: false })

    const response = await harness.call(await harness.staffToken(HELPLINE))

    expect(response.statusCode).toBe(401)
  })

  test('Should authorise staff from the token roles without calling the User Profile Service', async () => {
    harness = await createServer()

    const response = await harness.call(await harness.staffToken(HELPLINE))

    expect(response.statusCode).toBe(200)
    expect(harness.fetchFn.countFor(rolesUrl(HELPLINE))).toBe(0)
  })

  test('Should return 403 to a staff token without a roles claim', async () => {
    harness = await createServer()

    const response = await harness.call(
      await harness.staffToken('staff-no-claim', undefined)
    )

    expect(response.statusCode).toBe(403)
  })

  test('Should return 403 to a staff token whose roles claim is not an array', async () => {
    harness = await createServer()

    const response = await harness.call(
      await harness.staffToken(HELPLINE, 'HelplineTeam')
    )

    expect(response.statusCode).toBe(403)
  })

  test('Should not accept a vessel-scoped role for a staff caller', async () => {
    harness = await createServer()

    const response = await harness.call(
      await harness.staffToken(HELPLINE, ['admin--HelplineTeam'])
    )

    expect(response.statusCode).toBe(403)
  })

  test('Should return 401 without a token', async () => {
    harness = await createServer()

    const response = await harness.call()

    expect(response.statusCode).toBe(401)
  })
})
