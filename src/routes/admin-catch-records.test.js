import Hapi from '@hapi/hapi'

import {
  AuthorizationOutcome,
  DenialReason
} from '#/authorization/capability-authorizer.js'
import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import {
  ARTIFACT_TYPES,
  buildArtifactKey
} from '#/catch-recording/artifact/artifact-keys.js'
import { buildAdminSearchFields } from '#/catch-recording/domain/admin-search-text.js'
import { CATCH_RECORD_COLLECTION } from '#/catch-recording/persistence/catch-record-collection.js'
import { newDraftExample } from '#/catch-recording/domain/__fixtures__/canonical-catch-record.fixtures.js'

const BEARER = { authorization: 'Bearer token-1' }

function fakeArtifactStore() {
  const objects = new Map()
  return {
    objects,
    retrieveArtifact: vi.fn(async (key) => {
      if (!objects.has(key)) {
        throw new ApplicationError({
          category: 'RESOURCE_NOT_FOUND',
          code: 'CATCH_ARTIFACT_NOT_FOUND',
          message: 'not found'
        })
      }
      const body = objects.get(key)
      return { body, contentLength: body.length }
    })
  }
}

describe('#admin-catch-records routes (MongoDB-backed)', () => {
  // Loaded dynamically: config must be read after vitest-mongodb sets MONGO_URI
  let modules
  let mainServer
  let db
  let server
  let artifactStore
  let authorize

  async function seedRecord({
    id,
    reference,
    vesselName = 'Quatro',
    creatorId = 'user-1',
    tripEnd = '2026-10-05',
    numberOfSubmissions = 1,
    lateSubmission = false,
    channel = 'app',
    status = 'SUBMITTED',
    snapshots = []
  }) {
    const vessel = {
      ...newDraftExample.vessel,
      nameSnapshot: vesselName,
      administrationSnapshot: 'England',
      adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
    }
    const createdBySnapshot = {
      userId: creatorId,
      displayName: 'Alex Fisher',
      vesselRole: null
    }
    const document = {
      ...structuredClone(newDraftExample),
      _id: id,
      catchRecordReference: reference,
      status,
      version: 4,
      numberOfSubmissions,
      lateSubmission,
      channel,
      createdBySnapshot,
      receivedAt: '2026-10-06T10:00:00Z',
      retainedCatch: true,
      vessel,
      trip: {
        ...newDraftExample.trip,
        dateStarted: tripEnd,
        dateEnded: tripEnd
      },
      artifacts: snapshots.map((_, index) => ({
        submissionNumber: index + 1,
        type: ARTIFACT_TYPES.JSON_SNAPSHOT
      })),
      ...buildAdminSearchFields({
        catchRecordReference: reference,
        vessel,
        createdBySnapshot
      })
    }
    delete document.id
    await db.collection(CATCH_RECORD_COLLECTION).insertOne(document)

    snapshots.forEach((snapshot, index) => {
      artifactStore.objects.set(
        buildArtifactKey({
          catchRecordId: id,
          submissionNumber: index + 1,
          type: ARTIFACT_TYPES.JSON_SNAPSHOT
        }),
        Buffer.from(JSON.stringify(snapshot))
      )
    })
  }

  const get = (url) => server.inject({ method: 'GET', url, headers: BEARER })

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')
    const [fixtures, failActionModule, mapping, tracing, routes] =
      await Promise.all([
        import('#/authorization/authorization-test-fixtures.js'),
        import('#/common/helpers/fail-action.js'),
        import('#/plugins/error-mapping.js'),
        import('#/plugins/request-tracing.js'),
        import('./admin-catch-records.js')
      ])
    modules = { fixtures, failActionModule, mapping, tracing, routes }
    mainServer = await createServer()
    await mainServer.initialize()
    db = mainServer.db
  })

  afterAll(async () => {
    await mainServer.stop({ timeout: 1000 })
  })

  beforeEach(async () => {
    artifactStore = fakeArtifactStore()
    server = Hapi.server({
      routes: {
        validate: {
          options: { abortEarly: false },
          failAction: modules.failActionModule.failAction
        }
      }
    })
    await server.register([
      modules.tracing.requestTracing,
      modules.mapping.errorMapping
    ])
    ;({ authorize } = await modules.fixtures.registerStubAuthorization(server))
    server.decorate('request', 'db', () => db, { apply: true })
    server.decorate('request', 'catchArtifactStore', () => artifactStore, {
      apply: true
    })
    server.route(modules.routes.adminCatchRecords)
    await server.initialize()
  })

  afterEach(async () => {
    await server.stop({ timeout: 0 })
    await db.collection(CATCH_RECORD_COLLECTION).deleteMany({})
  })

  describe('authorization', () => {
    test.each([
      '/v1/admin/catch-records',
      '/v1/admin/catch-records/GBR-A-000000-000000'
    ])(
      'Should require catch-record.admin.read and answer 403 when it is not granted: %s',
      async (url) => {
        authorize.mockResolvedValue({
          outcome: AuthorizationOutcome.DENIED,
          reason: DenialReason.CAPABILITY_NOT_GRANTED
        })

        const response = await get(url)

        expect(response.statusCode).toBe(403)
        expect(authorize.mock.calls[0][1].capabilityId).toBe(
          'catch-record.admin.read'
        )
        expect(authorize.mock.calls[0][2].vesselId).toBeUndefined()
      }
    )

    test('Should answer 401 without a bearer token', async () => {
      const response = await server.inject({
        method: 'GET',
        url: '/v1/admin/catch-records'
      })

      expect(response.statusCode).toBe(401)
    })
  })

  describe('GET /v1/admin/catch-records', () => {
    test('Should list submitted records of every owner with the page envelope and hide drafts', async () => {
      await seedRecord({ id: 'r-1', reference: 'GBR-A-051026-000001' })
      await seedRecord({
        id: 'r-2',
        reference: 'GBR-B-051026-000002',
        creatorId: 'user-2',
        lateSubmission: true
      })
      await seedRecord({
        id: 'r-3',
        reference: 'GBR-C-051026-000003',
        numberOfSubmissions: 0,
        status: 'DRAFT'
      })

      const response = await get('/v1/admin/catch-records')

      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      const body = JSON.parse(response.payload)
      expect(body).toMatchObject({
        page: 1,
        pageSize: 10,
        totalItems: 2,
        totalPages: 1
      })
      expect(body.items.map((item) => item.reference)).toEqual([
        'GBR-A-051026-000001',
        'GBR-B-051026-000002'
      ])
      expect(body.items[1]).toMatchObject({
        displayStatus: 'late',
        lateSubmission: true,
        submissionCount: 1,
        amendmentInProgress: false,
        vessel: {
          name: 'Quatro',
          pln: 'PH123',
          rssNumber: 'RSS123456',
          administration: 'England',
          adminPort: { code: 'PLY', name: 'Plymouth' }
        },
        createdBy: { userId: 'user-2', displayName: 'Alex Fisher' }
      })
      expect(JSON.stringify(body)).not.toContain('searchText')
      expect(JSON.stringify(body)).not.toContain('ownerUserId')
    })

    test('AC-3.1 AC-3.2 Should search by text and combine status and channel filters', async () => {
      await seedRecord({
        id: 'r-1',
        reference: 'GBR-A-051026-000001',
        numberOfSubmissions: 2,
        channel: 'helpline'
      })
      await seedRecord({
        id: 'r-2',
        reference: 'GBR-B-051026-000002',
        vesselName: 'Other',
        numberOfSubmissions: 2,
        channel: 'app'
      })

      const byText = await get('/v1/admin/catch-records?s=quatro')
      const byFilters = await get(
        '/v1/admin/catch-records?status=amended&channel=helpline&channel=app&channel=helpline'
      )

      expect(
        JSON.parse(byText.payload).items.map((item) => item.reference)
      ).toEqual(['GBR-A-051026-000001'])
      expect(byFilters.statusCode).toBe(200)
      expect(JSON.parse(byFilters.payload).totalItems).toBe(2)
      const helplineOnly = await get(
        '/v1/admin/catch-records?status=amended&channel=helpline'
      )
      expect(JSON.parse(helplineOnly.payload).items).toHaveLength(1)
    })

    test('Should paginate and sort', async () => {
      await seedRecord({
        id: 'r-1',
        reference: 'GBR-A-051026-000001',
        tripEnd: '2026-01-01'
      })
      await seedRecord({
        id: 'r-2',
        reference: 'GBR-B-051026-000002',
        tripEnd: '2026-01-02'
      })

      const page = await get('/v1/admin/catch-records?page=2&pageSize=1')
      const reversed = await get('/v1/admin/catch-records?sort=-tripEndDate')

      expect(JSON.parse(page.payload)).toMatchObject({
        page: 2,
        pageSize: 1,
        totalItems: 2,
        totalPages: 2
      })
      expect(JSON.parse(page.payload).items[0].reference).toBe(
        'GBR-A-051026-000001'
      )
      expect(JSON.parse(reversed.payload).items[0].reference).toBe(
        'GBR-A-051026-000001'
      )
    })

    test.each([
      ['/v1/admin/catch-records?tripEndFrom=2026-13-01', 'INVALID_DATE'],
      ['/v1/admin/catch-records?tripEndTo=2026-02-30', 'INVALID_DATE'],
      ['/v1/admin/catch-records?tripEndFrom=yesterday', 'INVALID_DATE'],
      ['/v1/admin/catch-records?s=ab', 'SEARCH_TERM_TOO_SHORT'],
      ['/v1/admin/catch-records?vessel=ab', 'SEARCH_TERM_TOO_SHORT'],
      ['/v1/admin/catch-records?s=--', 'SEARCH_TERM_TOO_SHORT']
    ])('Should answer 400 %s with %s', async (url, code) => {
      const response = await get(url)

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.payload).code).toBe(code)
    })

    test('Should accept a short term when another filter narrows the search', async () => {
      await seedRecord({ id: 'r-1', reference: 'GBR-A-051026-000001' })

      const response = await get(
        '/v1/admin/catch-records?s=qu&channel=app&tripEndFrom=2026-10-05'
      )

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.payload).totalItems).toBe(1)
    })

    test.each([
      '/v1/admin/catch-records?pageSize=101',
      '/v1/admin/catch-records?pageSize=0',
      '/v1/admin/catch-records?page=0',
      '/v1/admin/catch-records?sort=ownerUserId',
      '/v1/admin/catch-records?status=draft',
      '/v1/admin/catch-records?channel=fax',
      `/v1/admin/catch-records?s=${'a'.repeat(65)}`,
      '/v1/admin/catch-records?unknown=1'
    ])('Should reject invalid input at the boundary: %s', async (url) => {
      const response = await get(url)

      expect(response.statusCode).toBe(400)
    })

    test('Should treat a blank search box as no filter', async () => {
      await seedRecord({ id: 'r-1', reference: 'GBR-A-051026-000001' })

      const response = await get('/v1/admin/catch-records?s=&vessel=')

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.payload).totalItems).toBe(1)
    })
  })

  describe('GET /v1/admin/catch-records/{reference}', () => {
    const original = {
      channel: 'app',
      amendment: null,
      createdAt: '2026-10-05T10:35:00Z',
      vessel: { ...newDraftExample.vessel, nameSnapshot: 'Original Name' },
      trip: newDraftExample.trip,
      gears: [],
      speciesNotLanded: []
    }
    const amended = {
      ...original,
      channel: 'helpline',
      vessel: { ...newDraftExample.vessel, nameSnapshot: 'Amended Name' },
      amendment: {
        reason: 'Corrected weight',
        amendedBy: { kind: 'staff', id: 's-1', displayName: 'MMO staff' },
        amendedAt: '2026-10-07T09:00:00Z'
      }
    }

    beforeEach(async () => {
      await seedRecord({
        id: 'r-1',
        reference: 'GBR-A-051026-000001',
        numberOfSubmissions: 2,
        snapshots: [original, amended]
      })
    })

    test('Should default to the latest submission and match the reference case-insensitively', async () => {
      const response = await get('/v1/admin/catch-records/gbr-a-051026-000001')

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.payload)).toMatchObject({
        id: 'r-1',
        reference: 'GBR-A-051026-000001',
        concurrencyVersion: 4,
        selectedSubmission: {
          number: 2,
          label: 'Amendment 1',
          isCurrent: true,
          isOriginal: false
        },
        displayStatus: 'amended',
        amended: true,
        amendment: { reason: 'Corrected weight' },
        channel: 'helpline',
        vessel: { name: 'Amended Name' }
      })
    })

    test('AC-3.4 Should return the original content for submission=1 after an amendment', async () => {
      const response = await get(
        '/v1/admin/catch-records/GBR-A-051026-000001?submission=1'
      )

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.payload)).toMatchObject({
        selectedSubmission: {
          number: 1,
          label: 'Original record',
          isOriginal: true
        },
        amendment: null,
        channel: 'app',
        vessel: { name: 'Original Name' },
        displayStatus: 'amended',
        concurrencyVersion: 4
      })
    })

    test.each([
      ['an unknown reference', '/v1/admin/catch-records/GBR-Z-000000-000000'],
      [
        'an unknown submission',
        '/v1/admin/catch-records/GBR-A-051026-000001?submission=3'
      ]
    ])('Should answer 404 for %s', async (_name, url) => {
      const response = await get(url)

      expect(response.statusCode).toBe(404)
      expect(JSON.parse(response.payload).code).toBe('CATCH_RECORD_NOT_FOUND')
    })

    test('Should answer 404 for a never-submitted draft', async () => {
      await seedRecord({
        id: 'r-9',
        reference: 'GBR-D-051026-000009',
        numberOfSubmissions: 0,
        status: 'DRAFT'
      })

      const response = await get('/v1/admin/catch-records/GBR-D-051026-000009')

      expect(response.statusCode).toBe(404)
    })

    test('Should flag an amendment in progress without exposing the draft content', async () => {
      await db
        .collection(CATCH_RECORD_COLLECTION)
        .updateOne({ _id: 'r-1' }, { $set: { status: 'DRAFT' } })

      const response = await get('/v1/admin/catch-records/GBR-A-051026-000001')

      expect(JSON.parse(response.payload)).toMatchObject({
        amendmentInProgress: true,
        vessel: { name: 'Amended Name' }
      })
    })

    test.each([
      '/v1/admin/catch-records/not-a-reference',
      '/v1/admin/catch-records/GBR-A-051026-000001?submission=0',
      '/v1/admin/catch-records/GBR-A-051026-000001?submission=1001',
      '/v1/admin/catch-records/GBR-A-051026-000001?submission=x'
    ])('Should reject invalid input at the boundary: %s', async (url) => {
      const response = await get(url)

      expect(response.statusCode).toBe(400)
    })

    test('Should surface an unreadable stored snapshot as a safe artifact failure', async () => {
      artifactStore.objects.set(
        buildArtifactKey({
          catchRecordId: 'r-1',
          submissionNumber: 2,
          type: ARTIFACT_TYPES.JSON_SNAPSHOT
        }),
        Buffer.from('not json')
      )

      const response = await get('/v1/admin/catch-records/GBR-A-051026-000001')

      expect(response.statusCode).toBeGreaterThanOrEqual(500)
      expect(response.payload).not.toContain('not json')
    })

    test('Should answer 404 when the submission artifact was never committed', async () => {
      await db
        .collection(CATCH_RECORD_COLLECTION)
        .updateOne({ _id: 'r-1' }, { $set: { artifacts: [] } })

      const response = await get('/v1/admin/catch-records/GBR-A-051026-000001')

      expect(response.statusCode).toBe(404)
    })
  })
})
