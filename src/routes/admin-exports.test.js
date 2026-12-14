import Hapi from '@hapi/hapi'

import {
  AuthorizationOutcome,
  DenialReason
} from '#/authorization/capability-authorizer.js'
import { buildAdminSearchFields } from '#/catch-recording/domain/admin-search-text.js'
import { configureAuditOutbox } from '#/catch-recording/persistence/audit-outbox-persistence.js'
import { AUDIT_OUTBOX_COLLECTION } from '#/catch-recording/persistence/audit-outbox-collection.js'
import { CATCH_RECORD_COLLECTION } from '#/catch-recording/persistence/catch-record-collection.js'
import { CATCH_ENTRIES_COLLECTION } from '#/catch-recording/persistence/catch-entries-collection.js'
import { newDraftExample } from '#/catch-recording/domain/__fixtures__/canonical-catch-record.fixtures.js'

const BEARER = { authorization: 'Bearer token-1' }
const RECORDS_URL = '/v1/admin/catch-records/export'
const ENTRIES_URL = '/v1/admin/catch-entries/export'

const RECORD_HEADERS =
  'Trip ID,Trip start date,Trip end date,Vessel,PLN,RSS,Admin port,Created by,User role,Retained catch,Status,Submission method,Created on'
const ENTRY_HEADERS =
  'Trip end date,Trip ID,PLN,Vessel name,Departure date,Departure port,Return port,Species,FAO code,Gear type,Weight (kg),Retained weight (kg),Admin port,RSS number,User ID,Created by,User role,Created on,Received on,Submission method,Retained catch,Trip status,Amendment reason,Gear measurements,Gear subrectangle,Weight below minimum size (kg),Weight discarded (kg),Trip notes'

const STAFF_DECISION = {
  outcome: AuthorizationOutcome.ALLOWED,
  grantedVesselIds: [],
  principal: { displayName: 'Sam Staff', roleName: 'MMO admin' }
}

const port = (code, name) => ({
  id: `port-${code}`,
  codeSnapshot: code,
  nameSnapshot: name
})

function gearOf(speciesCaught) {
  return {
    gear: { id: 'g-trawl', nameSnapshot: 'Otter trawl' },
    characteristics: [
      {
        characteristicId: 'c-1',
        nameSnapshot: 'Mesh size',
        value: 80,
        unitSnapshot: 'mm'
      },
      {
        characteristicId: 'c-2',
        nameSnapshot: 'Door weight',
        value: 12,
        unitSnapshot: 'kg'
      }
    ],
    statisticalArea: { codeSnapshot: '27.7.e' },
    speciesCaught
  }
}

const cod = {
  id: 'species-COD',
  nameSnapshot: 'Cod',
  faoCodeSnapshot: 'COD',
  weightAboveMinimumKg: 10.5,
  weightBelowMinimumKg: 2,
  weightLegallyDiscardedKg: 1
}

describe('#admin CSV export routes (MongoDB-backed)', () => {
  // Loaded dynamically: config must be read after vitest-mongodb sets MONGO_URI
  let modules
  let mainServer
  let db
  let server
  let authorize
  let logged

  /** Seeds a submitted record, and the entries built from its snapshot as a submission would. */
  async function seedTrip({
    id,
    reference,
    vesselName = 'Quatro',
    tripEnd = '2026-10-05',
    numberOfSubmissions = 1,
    lateSubmission = false,
    channel = 'app'
  }) {
    const vessel = {
      ...newDraftExample.vessel,
      nameSnapshot: vesselName,
      externalMarkSnapshot: 'PLN-1',
      rssSnapshot: 'RSS-1',
      adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
    }
    const trip = {
      dateStarted: '2026-10-03',
      dateEnded: tripEnd,
      departurePort: port('PLY', 'Plymouth'),
      returnPort: port('NEW', 'Newlyn')
    }
    const createdBySnapshot = {
      userId: 'user-1',
      displayName: 'Alex Fisher',
      vesselRole: 'Owner (Nominee)'
    }
    const stored = {
      numberOfSubmissions,
      lateSubmission,
      channel,
      retainedCatch: true,
      createdAt: '2026-10-06T08:30:00Z',
      receivedAt: '2026-10-06T10:00:00Z'
    }
    await db.collection(CATCH_RECORD_COLLECTION).insertOne({
      _id: id,
      catchRecordReference: reference,
      status: 'SUBMITTED',
      vessel,
      createdBySnapshot,
      trip,
      ...stored,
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
      snapshot: {
        ...structuredClone(newDraftExample),
        ...stored,
        catchRecordReference: reference,
        vessel,
        trip,
        createdBySnapshot,
        gears: [gearOf([cod])]
      }
    })
  }

  const getAs = (url, query = '') =>
    server.inject({ method: 'GET', url: `${url}${query}`, headers: BEARER })

  const toLines = (response) => response.payload.split('\r\n').filter(Boolean)

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')
    const [fixtures, failActionModule, mapping, tracing, routes, refresh, cfg] =
      await Promise.all([
        import('#/authorization/authorization-test-fixtures.js'),
        import('#/common/helpers/fail-action.js'),
        import('#/plugins/error-mapping.js'),
        import('#/plugins/request-tracing.js'),
        Promise.all([
          import('./admin-catch-records.js'),
          import('./admin-catch-entries.js'),
          import('./admin-exports.js')
        ]),
        import('#/catch-recording/controller/catch-entry-refresh.js'),
        import('#/config.js')
      ])
    modules = {
      fixtures,
      failActionModule,
      mapping,
      tracing,
      routes: routes.flatMap((module) => Object.values(module)).flat(),
      refresh,
      config: cfg.config
    }
    mainServer = await createServer()
    await mainServer.initialize()
    db = mainServer.db
  })

  afterAll(async () => {
    await mainServer.stop({ timeout: 1000 })
  })

  beforeEach(async () => {
    logged = []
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
    ;({ authorize } = await modules.fixtures.registerStubAuthorization(server, {
      authorize: async () => STAFF_DECISION
    }))
    server.decorate('request', 'db', () => db, { apply: true })
    server.decorate('request', 'logger', {
      info: (entry) => logged.push(entry)
    })
    server.route(
      modules.routes.filter(
        (route) => route && typeof route === 'object' && route.method
      )
    )
    await server.initialize()
  })

  afterEach(async () => {
    modules.config.set('adminRoutes.exportMaxRows', 50_000)
    configureAuditOutbox({ enabled: false })
    await server.stop({ timeout: 0 })
    await Promise.all(
      [
        CATCH_RECORD_COLLECTION,
        CATCH_ENTRIES_COLLECTION,
        AUDIT_OUTBOX_COLLECTION,
        'catch-record-notes'
      ].map((name) => db.collection(name).deleteMany({}))
    )
  })

  describe('authorization', () => {
    test('Should require catch-record.admin.export for the catch-record export and answer 403 when denied', async () => {
      authorize.mockResolvedValue({
        outcome: AuthorizationOutcome.DENIED,
        reason: DenialReason.CAPABILITY_NOT_GRANTED
      })

      const response = await getAs(RECORDS_URL)

      expect(response.statusCode).toBe(403)
      expect(authorize.mock.calls[0][1].capabilityId).toBe(
        'catch-record.admin.export'
      )
    })

    test('Should require both export and read-breakdown for the entries export', async () => {
      await getAs(ENTRIES_URL)

      expect(
        authorize.mock.calls.map((call) => call[1].capabilityId)
      ).toStrictEqual([
        'catch-record.admin.export',
        'catch-record.admin.read-breakdown'
      ])
    })

    test('Should refuse the entries export, writing no data, when read-breakdown is missing', async () => {
      await seedTrip({ id: 'r-1', reference: 'GBR-A-051026-000001' })
      authorize.mockImplementation(async (_user, capability) =>
        capability.capabilityId === 'catch-record.admin.read-breakdown'
          ? {
              outcome: AuthorizationOutcome.DENIED,
              reason: DenialReason.CAPABILITY_NOT_GRANTED
            }
          : STAFF_DECISION
      )

      const response = await getAs(ENTRIES_URL)

      expect(response.statusCode).toBe(403)
      expect(response.payload).not.toContain('Quatro')
    })

    test('Should answer 401 without a bearer token', async () => {
      const response = await server.inject({ method: 'GET', url: RECORDS_URL })

      expect(response.statusCode).toBe(401)
    })
  })

  describe('GET /v1/admin/catch-records/export', () => {
    beforeEach(async () => {
      await seedTrip({ id: 'r-1', reference: 'GBR-A-051026-000001' })
      await seedTrip({
        id: 'r-2',
        reference: 'GBR-B-061026-000002',
        vesselName: 'Valkyrie',
        tripEnd: '2026-10-06',
        numberOfSubmissions: 2,
        channel: 'web'
      })
      await seedTrip({
        id: 'r-3',
        reference: 'GBR-C-071026-000003',
        vesselName: 'Mistral',
        tripEnd: '2026-10-07',
        lateSubmission: true,
        channel: 'helpline'
      })
    })

    test('Should be the literal export route, not the {reference} detail route (AC-9.1)', async () => {
      const response = await getAs(RECORDS_URL)

      expect(response.statusCode).toBe(200)
      expect(response.headers['content-type']).toBe('text/csv; charset=utf-8')
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.headers['content-disposition']).toMatch(
        /^attachment; filename="catch-records-\d{4}-\d{2}-\d{2}\.csv"$/
      )
    })

    test('Should write the exact headers and one formatted row per record', async () => {
      const response = await getAs(RECORDS_URL, '?sort=-tripEndDate')

      const lines = toLines(response)
      expect(lines[0]).toBe(RECORD_HEADERS)
      expect(lines).toHaveLength(4)
      expect(lines.slice(1)).toStrictEqual([
        'GBR-A-051026-000001,3 October 2026,5 October 2026,Quatro,PLN-1,RSS-1,Plymouth,Alex Fisher,Owner (Nominee),Yes,Received,App,6 October 2026',
        'GBR-B-061026-000002,3 October 2026,6 October 2026,Valkyrie,PLN-1,RSS-1,Plymouth,Alex Fisher,Owner (Nominee),Yes,Amended,Web,6 October 2026',
        'GBR-C-071026-000003,3 October 2026,7 October 2026,Mistral,PLN-1,RSS-1,Plymouth,Alex Fisher,Owner (Nominee),Yes,Late,Helpline,6 October 2026'
      ])
    })

    test('Should apply the search filters and ignore paging', async () => {
      const response = await getAs(
        RECORDS_URL,
        '?vessel=valkyrie&page=5&pageSize=1'
      )

      const lines = toLines(response)
      expect(lines).toHaveLength(2)
      expect(lines[1]).toContain('Valkyrie')
    })

    test('Should reject an invalid date filter exactly as the search does', async () => {
      const response = await getAs(RECORDS_URL, '?tripEndFrom=2026-02-31')

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.payload).code).toBe('INVALID_DATE')
    })

    test('Should answer 422 EXPORT_TOO_LARGE without a count when more rows than the cap match, and succeed at the cap (AC-9.2, AC-9.4)', async () => {
      modules.config.set('adminRoutes.exportMaxRows', 2)

      const tooLarge = await getAs(RECORDS_URL)

      expect(tooLarge.statusCode).toBe(422)
      const error = JSON.parse(tooLarge.payload)
      expect(error.code).toBe('EXPORT_TOO_LARGE')
      expect(error.message).toBe('More than 2 rows match. Narrow the filters.')
      expect(error.details).toStrictEqual([
        {
          code: 'EXPORT_TOO_LARGE',
          message: 'More than 2 rows match. Narrow the filters.',
          limit: 2
        }
      ])
      expect(tooLarge.payload).not.toMatch(/total|count/i)

      modules.config.set('adminRoutes.exportMaxRows', 3)
      const atCap = await getAs(RECORDS_URL)

      expect(atCap.statusCode).toBe(200)
      expect(toLines(atCap)).toHaveLength(4)
    })

    test('Should default the cap to 50,000 rows without a code change (AC-9.2)', () => {
      expect(modules.config.default('adminRoutes.exportMaxRows')).toBe(50_000)
    })

    test('Should write only the header row when nothing matches', async () => {
      const response = await getAs(RECORDS_URL, '?vessel=nonexistent')

      expect(toLines(response)).toStrictEqual([RECORD_HEADERS])
    })

    test('Should log the export without filter values (TRIP_DATA_EXPORTED hook)', async () => {
      await getAs(RECORDS_URL, '?vessel=valkyrie')

      expect(logged).toStrictEqual([
        {
          event: 'trip-data-exported',
          exportKind: 'catch-records',
          filterNames: ['vessel'],
          rowCount: 1,
          completed: true,
          actorUserId: 'owner-1',
          actorRole: 'MMO admin'
        }
      ])
    })
  })

  describe('TRIP_DATA_EXPORTED audit outbox', () => {
    test('Should enqueue one durable event carrying the filter values, only while enabled', async () => {
      await seedTrip({ id: 'r-1', reference: 'GBR-A-051026-000001' })
      const entries = () =>
        db.collection(AUDIT_OUTBOX_COLLECTION).find({}).toArray()

      await getAs(RECORDS_URL, '?vessel=quatro')
      expect(await entries()).toHaveLength(0)

      configureAuditOutbox({ enabled: true })
      await getAs(RECORDS_URL, '?vessel=quatro')

      const [entry] = await entries()
      expect(entry.payload).toMatchObject({
        action: { code: 'TRIP_DATA_EXPORTED' },
        actor: { kind: 'staff', id: 'owner-1', role: 'MMO admin' },
        details: {
          exportKind: 'catch-records',
          filters: { vessel: 'quatro' },
          rowCount: 1,
          completed: true
        }
      })
      expect(logged[logged.length - 1]).not.toHaveProperty('filters')
    })
  })

  describe('GET /v1/admin/catch-entries/export', () => {
    beforeEach(async () => {
      await seedTrip({ id: 'r-1', reference: 'GBR-A-051026-000001' })
      await seedTrip({
        id: 'r-2',
        reference: 'GBR-B-061026-000002',
        vesselName: 'Valkyrie',
        tripEnd: '2026-10-06'
      })
      const notes = db.collection('catch-record-notes')
      await notes.insertMany([
        {
          _id: 'n-2',
          catchRecordId: 'r-1',
          sequence: 2,
          text: '=HYPERLINK("http://example.test")',
          createdAt: '2026-10-07T14:05:00Z',
          author: { id: 'staff-2', displayName: 'Pat Staff', role: 'MMO admin' }
        },
        {
          _id: 'n-1',
          catchRecordId: 'r-1',
          sequence: 1,
          text: 'First, "quoted" note',
          createdAt: '2026-10-06T09:00:00Z',
          author: { id: 'staff-1', displayName: 'Sam Staff', role: 'MMO admin' }
        }
      ])
    })

    test('Should write the exact headers and the breakdown row with its notes, oldest first', async () => {
      const response = await getAs(ENTRIES_URL, '?vessel=quatro&sort=reference')

      expect(response.statusCode).toBe(200)
      expect(response.headers['content-disposition']).toMatch(
        /^attachment; filename="catch-entries-\d{4}-\d{2}-\d{2}\.csv"$/
      )
      const lines = toLines(response)
      expect(lines[0]).toBe(ENTRY_HEADERS)
      expect(lines[1]).toBe(
        '5 October 2026,GBR-A-051026-000001,PLN-1,Quatro,3 October 2026,Plymouth,Newlyn,Cod,COD,Otter trawl,13.5,10.5,Plymouth,RSS-1,user-1,Alex Fisher,Owner (Nominee),6 October 2026,6 October 2026,App,Yes,Received,,Mesh size: 80 mm; Door weight: 12 kg,27.7.e,2,1,' +
          '"6 October 2026, 10:00 (Sam Staff): First, ""quoted"" note | 7 October 2026, 15:05 (Pat Staff): \'=HYPERLINK(""http://example.test"")"'
      )
    })

    test('Should export a note beginning with a formula trigger as text (AC-9.3)', async () => {
      const response = await getAs(ENTRIES_URL, '?vessel=quatro')

      expect(response.payload).toContain("(Pat Staff): '=HYPERLINK(")
    })

    test('Should leave Trip notes empty for a trip with no notes and keep one row per catch', async () => {
      const response = await getAs(ENTRIES_URL, '?vessel=valkyrie')

      const lines = toLines(response)
      expect(lines).toHaveLength(2)
      expect(lines[1].endsWith(',')).toBe(true)
    })

    test('Should apply the entry filters and ignore paging', async () => {
      const response = await getAs(
        ENTRIES_URL,
        '?species=cod&tripEndFrom=2026-10-06&page=9&pageSize=1'
      )

      const lines = toLines(response)
      expect(lines).toHaveLength(2)
      expect(lines[1]).toContain('GBR-B-061026-000002')
    })

    test('Should write only the header row when a text filter matches nothing', async () => {
      const response = await getAs(ENTRIES_URL, '?vessel=nonexistent')

      expect(toLines(response)).toStrictEqual([ENTRY_HEADERS])
    })

    test('Should answer 422 EXPORT_TOO_LARGE when more entries than the cap match', async () => {
      modules.config.set('adminRoutes.exportMaxRows', 1)

      const response = await getAs(ENTRIES_URL)

      expect(response.statusCode).toBe(422)
      expect(JSON.parse(response.payload).code).toBe('EXPORT_TOO_LARGE')
    })
  })
})
