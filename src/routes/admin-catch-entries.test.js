import Hapi from '@hapi/hapi'

import {
  AuthorizationOutcome,
  DenialReason
} from '#/authorization/capability-authorizer.js'
import { buildAdminSearchFields } from '#/catch-recording/domain/admin-search-text.js'
import { CATCH_RECORD_COLLECTION } from '#/catch-recording/persistence/catch-record-collection.js'
import { CATCH_ENTRIES_COLLECTION } from '#/catch-recording/persistence/catch-entries-collection.js'
import { newDraftExample } from '#/catch-recording/domain/__fixtures__/canonical-catch-record.fixtures.js'

const BEARER = { authorization: 'Bearer token-1' }
const URL = '/v1/admin/catch-entries'

function port(code, name) {
  return { id: `port-${code}`, codeSnapshot: code, nameSnapshot: name }
}

function catchOf(faoCode, name, above, below = null, discarded = null) {
  return {
    id: `species-${faoCode}`,
    nameSnapshot: name,
    faoCodeSnapshot: faoCode,
    weightAboveMinimumKg: above,
    weightBelowMinimumKg: below,
    weightLegallyDiscardedKg: discarded
  }
}

function gearOf(id, name, speciesCaught) {
  return {
    gear: { id, nameSnapshot: name },
    characteristics: [],
    statisticalArea: { codeSnapshot: '27.7.e' },
    speciesCaught
  }
}

describe('#admin-catch-entries route (MongoDB-backed)', () => {
  // Loaded dynamically: config must be read after vitest-mongodb sets MONGO_URI
  let modules
  let mainServer
  let db
  let server
  let authorize

  /** Seeds a submitted record and the entries built from its snapshot, as a submission would. */
  async function seedTrip({
    id,
    reference,
    vesselName = 'Quatro',
    tripEnd = '2026-10-05',
    departurePort = port('PLY', 'Plymouth'),
    returnPort = port('NEW', 'Newlyn'),
    numberOfSubmissions = 1,
    gears
  }) {
    const vessel = {
      ...newDraftExample.vessel,
      nameSnapshot: vesselName,
      adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
    }
    const snapshot = {
      ...structuredClone(newDraftExample),
      catchRecordReference: reference,
      numberOfSubmissions,
      channel: 'app',
      lateSubmission: false,
      receivedAt: '2026-10-06T10:00:00Z',
      vessel,
      trip: {
        dateStarted: tripEnd,
        dateEnded: tripEnd,
        departurePort,
        returnPort
      },
      gears
    }
    const createdBySnapshot = { userId: 'user-1', displayName: 'Alex Fisher' }
    await db.collection(CATCH_RECORD_COLLECTION).insertOne({
      _id: id,
      catchRecordReference: reference,
      status: 'SUBMITTED',
      numberOfSubmissions,
      vessel,
      createdBySnapshot,
      trip: snapshot.trip,
      ...buildAdminSearchFields({
        catchRecordReference: reference,
        vessel,
        createdBySnapshot
      })
    })
    await modules.refresh.refreshCatchEntries({
      db,
      recordId: id,
      reference,
      snapshot: { ...snapshot, createdBySnapshot }
    })
  }

  const get = (query = '') =>
    server.inject({ method: 'GET', url: `${URL}${query}`, headers: BEARER })

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')
    const [
      fixtures,
      failActionModule,
      mapping,
      tracing,
      routes,
      refresh,
      vocab
    ] = await Promise.all([
      import('#/authorization/authorization-test-fixtures.js'),
      import('#/common/helpers/fail-action.js'),
      import('#/plugins/error-mapping.js'),
      import('#/plugins/request-tracing.js'),
      import('./admin-catch-entries.js'),
      import('#/catch-recording/controller/catch-entry-refresh.js'),
      import('#/catch-recording/controller/admin-catch-entry-vocabulary.js')
    ])
    modules = {
      fixtures,
      failActionModule,
      mapping,
      tracing,
      routes,
      refresh,
      vocab
    }
    mainServer = await createServer()
    await mainServer.initialize()
    db = mainServer.db
  })

  afterAll(async () => {
    await mainServer.stop({ timeout: 1000 })
  })

  beforeEach(async () => {
    modules.vocab.resetVocabularyCache()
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
    server.route(modules.routes.adminCatchEntries)
    await server.initialize()
  })

  afterEach(async () => {
    await server.stop({ timeout: 0 })
    await db.collection(CATCH_RECORD_COLLECTION).deleteMany({})
    await db.collection(CATCH_ENTRIES_COLLECTION).deleteMany({})
  })

  describe('authorization', () => {
    test('Should require catch-record.admin.read-breakdown and answer 403 when it is not granted', async () => {
      authorize.mockResolvedValue({
        outcome: AuthorizationOutcome.DENIED,
        reason: DenialReason.CAPABILITY_NOT_GRANTED
      })

      const response = await get()

      expect(response.statusCode).toBe(403)
      expect(authorize.mock.calls[0][1].capabilityId).toBe(
        'catch-record.admin.read-breakdown'
      )
    })

    test('Should answer 401 without a bearer token', async () => {
      const response = await server.inject({ method: 'GET', url: URL })

      expect(response.statusCode).toBe(401)
    })
  })

  describe('GET /v1/admin/catch-entries', () => {
    beforeEach(async () => {
      await seedTrip({
        id: 'r-1',
        reference: 'GBR-A-051026-000001',
        gears: [
          gearOf('g-trawl', 'Otter trawl', [
            catchOf('SCR', 'Scallops', 10.5, 2, 1),
            catchOf('COD', 'Cod', 4)
          ]),
          gearOf('g-dredge', 'Scallop dredge', [
            catchOf('SCR', 'Scallops', 3.25)
          ])
        ]
      })
      await seedTrip({
        id: 'r-2',
        reference: 'GBR-B-061026-000002',
        vesselName: 'Valkyrie',
        tripEnd: '2026-10-06',
        departurePort: port('HAS', 'Hastings'),
        returnPort: port('DOV', 'Dover'),
        gears: [gearOf('g-trawl', 'Otter trawl', [catchOf('SOL', 'Sole', 7)])]
      })
    })

    test('Should return one row per gear and catch with the F-3.3 weights and the page envelope', async () => {
      const response = await get('?sort=reference')

      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      const body = JSON.parse(response.payload)
      expect(body).toMatchObject({
        page: 1,
        pageSize: 10,
        totalItems: 4,
        totalPages: 1
      })
      expect(body.items.map((item) => item.species.faoCode)).toStrictEqual([
        'COD',
        'SCR',
        'SCR',
        'SOL'
      ])
      expect(body.items[1]).toMatchObject({
        reference: 'GBR-A-051026-000001',
        tripEndDate: '2026-10-05',
        gear: { id: 'g-trawl', name: 'Otter trawl' },
        weightKg: 13.5,
        retainedWeightKg: 10.5,
        belowMinimumSizeKg: 2,
        discardedKg: 1,
        displayStatus: 'received'
      })
      expect(body.items[0]).toMatchObject({
        weightKg: 4,
        belowMinimumSizeKg: null
      })
      expect(body.items[1]).not.toHaveProperty('recordId')
      expect(body.items[1]).not.toHaveProperty('_id')
    })

    test('Should answer one row per gear and trip for a species filter (AC-8.1)', async () => {
      const response = await get('?species=scr')

      const body = JSON.parse(response.payload)
      expect(body.totalItems).toBe(2)
      expect(body.items.map((item) => item.gear.id).sort()).toStrictEqual([
        'g-dredge',
        'g-trawl'
      ])
    })

    test('Should match a species by name as well as by FAO code', async () => {
      const response = await get('?species=scall')

      expect(JSON.parse(response.payload).totalItems).toBe(2)
    })

    test('Should match the port filter against departure OR return port (AC-8.2)', async () => {
      const departure = await get('?port=hastings')
      const returned = await get('?port=dover')
      const both = await get('?port=Newlyn')

      expect(JSON.parse(departure.payload).items[0].reference).toBe(
        'GBR-B-061026-000002'
      )
      expect(JSON.parse(returned.payload).items[0].reference).toBe(
        'GBR-B-061026-000002'
      )
      expect(JSON.parse(both.payload).totalItems).toBe(3)
    })

    test('Should filter by gear type and admin port', async () => {
      const gear = await get('?gearType=dredge')
      const adminPort = await get('?adminPort=plym')

      expect(JSON.parse(gear.payload).totalItems).toBe(1)
      expect(JSON.parse(adminPort.payload).totalItems).toBe(4)
    })

    test('Should resolve the vessel filter through the record search fields', async () => {
      const response = await get('?vessel=valkyrie')

      const body = JSON.parse(response.payload)
      expect(body.totalItems).toBe(1)
      expect(body.items[0].vessel.name).toBe('Valkyrie')
    })

    test('Should resolve s to the entries of the record matched by Trip ID', async () => {
      const response = await get('?s=GBR-B-061026')

      expect(JSON.parse(response.payload).totalItems).toBe(1)
    })

    test('Should filter by trip end date range and weight bounds', async () => {
      const range = await get('?tripEndFrom=2026-10-06&tripEndTo=2026-10-06')
      const weight = await get('?weightMin=5&weightMax=10')

      expect(JSON.parse(range.payload).totalItems).toBe(1)
      expect(
        JSON.parse(weight.payload).items.map((item) => item.weightKg)
      ).toStrictEqual([7])
    })

    test('Should answer an empty page, without error, when a text filter matches nothing', async () => {
      const response = await get('?species=zzzzz')

      expect(JSON.parse(response.payload)).toMatchObject({
        items: [],
        totalItems: 0,
        totalPages: 0
      })
    })

    test('Should sort and paginate with a stable order', async () => {
      const first = await get('?sort=-weightKg&pageSize=2')
      const second = await get('?sort=-weightKg&pageSize=2&page=2')

      expect(
        JSON.parse(first.payload).items.map((item) => item.weightKg)
      ).toStrictEqual([13.5, 7])
      expect(
        JSON.parse(second.payload).items.map((item) => item.weightKg)
      ).toStrictEqual([4, 3.25])
      expect(JSON.parse(second.payload).totalPages).toBe(2)
    })

    test('Should show an amendment replacing the weights of the superseded version (AC-8.3)', async () => {
      await modules.refresh.refreshCatchEntries({
        db,
        recordId: 'r-2',
        reference: 'GBR-B-061026-000002',
        snapshot: {
          ...structuredClone(newDraftExample),
          numberOfSubmissions: 2,
          amendment: { reason: 'Weight corrected' },
          trip: {
            dateStarted: '2026-10-06',
            dateEnded: '2026-10-06',
            departurePort: port('HAS', 'Hastings'),
            returnPort: port('DOV', 'Dover')
          },
          gears: [gearOf('g-trawl', 'Otter trawl', [catchOf('SOL', 'Sole', 9)])]
        }
      })

      const response = await get('?vessel=valkyrie')

      const { items } = JSON.parse(response.payload)
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({
        weightKg: 9,
        displayStatus: 'amended',
        amendmentReason: 'Weight corrected'
      })
    })

    test.each([
      ['a non-numeric weight', '?weightMin=heavy'],
      ['a negative weight', '?weightMin=-1'],
      ['a page size above the maximum', '?pageSize=101'],
      ['an unknown sort key', '?sort=password'],
      ['an unknown parameter', '?foo=bar']
    ])('Should answer 400 for %s', async (_label, query) => {
      const response = await get(query)

      expect(response.statusCode).toBe(400)
    })

    test('Should answer 400 INVALID_DATE for an impossible calendar date', async () => {
      const response = await get('?tripEndFrom=2026-02-30')

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.payload).code).toBe('INVALID_DATE')
    })

    test('Should reject a text term under three characters unless the trip end range narrows it', async () => {
      const rejected = await get('?vessel=qu')
      const allowed = await get('?vessel=qu&tripEndFrom=2026-10-01')

      expect(rejected.statusCode).toBe(400)
      expect(JSON.parse(rejected.payload).code).toBe('SEARCH_TERM_TOO_SHORT')
      expect(allowed.statusCode).toBe(200)
    })

    test('Should not treat a regex or operator in a filter as anything but text', async () => {
      const response = await get('?species=' + encodeURIComponent('.*'))

      expect(response.statusCode).toBe(200)
      expect(JSON.parse(response.payload).totalItems).toBe(0)
    })
  })
})
