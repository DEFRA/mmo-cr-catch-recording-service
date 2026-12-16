import Hapi from '@hapi/hapi'

import { getAuthenticatedUser } from '#/authentication/entra/authenticated-user-context.js'
import { errorMapping } from '#/plugins/error-mapping.js'
import {
  entraAuthentication,
  ENTRA_AUTH_STRATEGY
} from './entra-authentication.js'
import { entraSigningKeys } from './entra-signing-keys.js'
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
const SUBJECT = '00000000-0000-4000-8000-000000000042'

const baseEntra = {
  userIssuer: TEST_ISSUER,
  userAudience: TEST_AUDIENCE,
  userOidcMetadataUrl: TEST_METADATA_URL,
  allowedAlgorithms: ['RS256'],
  userIdClaim: 'oid',
  metadataRefreshIntervalSeconds: 3600,
  minimumRefreshIntervalSeconds: 60,
  requestTimeoutMs: 1000
}
const staffEntra = {
  ...baseEntra,
  staffIssuer: STAFF_ISSUER,
  staffAudience: STAFF_AUDIENCE,
  staffOidcMetadataUrl: STAFF_METADATA_URL
}

async function createTestServer(entra, fetchFn) {
  const server = Hapi.server()
  server.logger = { warn: () => {}, debug: () => {} }
  await server.register([
    errorMapping,
    { plugin: entraSigningKeys, options: { entra, fetchFn } },
    { plugin: entraAuthentication, options: { entra } }
  ])
  server.route({
    method: 'GET',
    path: '/protected',
    options: { auth: ENTRA_AUTH_STRATEGY },
    handler: (request) => ({ user: getAuthenticatedUser(request) })
  })
  await server.initialize()
  return server
}

describe('#entraAuthentication with a workforce (staff) tenant', () => {
  let userKey
  let staffKey
  let server
  let fetchFn

  beforeAll(async () => {
    userKey = await createTestSigningKey('user-kid')
    staffKey = await createTestSigningKey('staff-kid')
  })

  beforeEach(async () => {
    fetchFn = createFetchStub({
      [TEST_METADATA_URL]: {
        json: { issuer: TEST_ISSUER, jwks_uri: TEST_JWKS_URI }
      },
      [TEST_JWKS_URI]: { json: { keys: [userKey.publicJwk] } },
      [STAFF_METADATA_URL]: {
        json: { issuer: STAFF_ISSUER, jwks_uri: STAFF_JWKS_URI }
      },
      [STAFF_JWKS_URI]: { json: { keys: [staffKey.publicJwk] } }
    })
    server = await createTestServer(staffEntra, fetchFn)
  })

  afterEach(async () => {
    await server.stop({ timeout: 0 })
  })

  const get = (token) =>
    server.inject({
      method: 'GET',
      url: '/protected',
      headers: { authorization: `Bearer ${token}` }
    })

  const staffToken = (overrides = {}) =>
    signTestToken(staffKey, {
      claims: { iss: STAFF_ISSUER, aud: STAFF_AUDIENCE, oid: SUBJECT },
      ...overrides
    })

  test('Should classify a token from the workforce tenant as staff', async () => {
    const response = await get(await staffToken())

    expect(response.statusCode).toBe(200)
    expect(response.result.user).toEqual({
      userId: SUBJECT,
      kind: 'staff',
      clientId: null,
      roles: []
    })
  })

  test('Should carry the plain role ids of the staff token and drop invalid entries', async () => {
    const response = await get(
      await staffToken({
        claims: {
          iss: STAFF_ISSUER,
          aud: STAFF_AUDIENCE,
          oid: SUBJECT,
          roles: ['HelplineTeam', 'bad role', 42, 'HelplineTeam']
        }
      })
    )

    expect(response.statusCode).toBe(200)
    expect(response.result.user.roles).toEqual(['HelplineTeam'])
  })

  test('Should classify the same subject from the customer tenant as user', async () => {
    const response = await get(
      await signTestToken(userKey, { claims: { oid: SUBJECT } })
    )

    expect(response.statusCode).toBe(200)
    expect(response.result.user).toEqual({
      userId: SUBJECT,
      kind: 'user',
      clientId: null
    })
  })

  test('Should ignore kind, roles and groups claims on a customer token', async () => {
    const response = await get(
      await signTestToken(userKey, {
        claims: {
          oid: SUBJECT,
          kind: 'staff',
          roles: ['admin'],
          groups: ['staff']
        }
      })
    )

    expect(response.statusCode).toBe(200)
    expect(response.result.user).toEqual({
      userId: SUBJECT,
      kind: 'user',
      clientId: null
    })
  })

  test('Should reject a token from an unlisted issuer without any key lookup', async () => {
    const token = await signTestToken(userKey, {
      claims: { iss: 'https://login.unknown.test.invalid/v2.0' }
    })

    const response = await get(token)

    expect(response.statusCode).toBe(401)
    expect(fetchFn.calls).toHaveLength(0)
  })

  test('Should reject a token that has no issuer claim', async () => {
    const response = await get(
      await signTestToken(userKey, { claims: { iss: undefined } })
    )

    expect(response.statusCode).toBe(401)
  })

  test('Should reject a staff-issuer token signed with the customer tenant key', async () => {
    const token = await signTestToken(userKey, {
      claims: { iss: STAFF_ISSUER, aud: STAFF_AUDIENCE }
    })

    const response = await get(token)

    expect(response.statusCode).toBe(401)
  })

  test('Should reject a customer-issuer token signed with the staff tenant key', async () => {
    const token = await signTestToken(staffKey, {
      claims: { iss: TEST_ISSUER }
    })

    const response = await get(token)

    expect(response.statusCode).toBe(401)
  })

  test('Should reject a customer-audience token presented with the staff issuer', async () => {
    const token = await signTestToken(staffKey, {
      claims: { iss: STAFF_ISSUER, aud: TEST_AUDIENCE }
    })

    const response = await get(token)

    expect(response.statusCode).toBe(401)
  })

  test('Should reject a staff-audience token presented with the customer issuer', async () => {
    const token = await signTestToken(userKey, {
      claims: { aud: STAFF_AUDIENCE }
    })

    const response = await get(token)

    expect(response.statusCode).toBe(401)
  })

  test('Should reject an expired staff token', async () => {
    const response = await get(await staffToken({ expiresIn: -10 }))

    expect(response.statusCode).toBe(401)
  })

  test.each([
    ['kind', 'staff'],
    ['roles', ['Service Manager']],
    ['groups', ['admin']]
  ])(
    'Should never let a customer token %s claim elevate it to staff',
    async (claim, value) => {
      const token = await signTestToken(userKey, { claims: { [claim]: value } })

      const response = await get(token)

      expect(response.result.user.kind).toBe('user')
    }
  )

  test('Should reject a token with a malformed payload', async () => {
    const response = await get('a.b.c')

    expect(response.statusCode).toBe(401)
  })
})

describe('#entraAuthentication with staff access disabled', () => {
  test('Should reject a workforce tenant token with 401 when no staff tenant is configured', async () => {
    const staffKey = await createTestSigningKey('staff-kid')
    const server = await createTestServer(baseEntra, createFetchStub({}))

    const response = await server.inject({
      method: 'GET',
      url: '/protected',
      headers: {
        authorization: `Bearer ${await signTestToken(staffKey, {
          claims: { iss: STAFF_ISSUER, aud: STAFF_AUDIENCE }
        })}`
      }
    })

    expect(response.statusCode).toBe(401)
    await server.stop({ timeout: 0 })
  })

  test('Should still authenticate customer tokens through the deprecated ENTRA_ISSUER fallback names', async () => {
    const userKey = await createTestSigningKey('user-kid')
    const fetchFn = createFetchStub({
      [TEST_METADATA_URL]: {
        json: { issuer: TEST_ISSUER, jwks_uri: TEST_JWKS_URI }
      },
      [TEST_JWKS_URI]: { json: { keys: [userKey.publicJwk] } }
    })
    const { allowedAlgorithms, userIdClaim, ...timeouts } = baseEntra
    const legacy = {
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      oidcMetadataUrl: TEST_METADATA_URL,
      allowedAlgorithms,
      userIdClaim,
      metadataRefreshIntervalSeconds: timeouts.metadataRefreshIntervalSeconds,
      minimumRefreshIntervalSeconds: timeouts.minimumRefreshIntervalSeconds,
      requestTimeoutMs: timeouts.requestTimeoutMs
    }
    const server = await createTestServer(legacy, fetchFn)

    const response = await server.inject({
      method: 'GET',
      url: '/protected',
      headers: { authorization: `Bearer ${await signTestToken(userKey)}` }
    })

    expect(response.statusCode).toBe(200)
    expect(response.result.user.kind).toBe('user')
    await server.stop({ timeout: 0 })
  })
})
