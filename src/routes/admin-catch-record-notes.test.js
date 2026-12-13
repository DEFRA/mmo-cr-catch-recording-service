import Hapi from '@hapi/hapi'

import {
  AuthorizationOutcome,
  DenialReason
} from '#/authorization/capability-authorizer.js'
import { buildAdminSearchFields } from '#/catch-recording/domain/admin-search-text.js'
import { CATCH_RECORD_COLLECTION } from '#/catch-recording/persistence/catch-record-collection.js'
import { newDraftExample } from '#/catch-recording/domain/__fixtures__/canonical-catch-record.fixtures.js'

const BEARER = { authorization: 'Bearer token-1' }
const REFERENCE = 'GBR-A-051026-000001'
const NOTES_URL = `/v1/admin/catch-records/${REFERENCE}/notes`

const STAFF_DECISION = {
  outcome: AuthorizationOutcome.ALLOWED,
  grantedVesselIds: [],
  principal: { displayName: 'Sam Staff', roleName: 'MMO admin' }
}

describe('#admin trip notes routes (MongoDB-backed)', () => {
  // Loaded dynamically: config must be read after vitest-mongodb sets MONGO_URI
  let modules
  let mainServer
  let db
  let server
  let authorize

  async function seedRecord({
    id = 'r-1',
    reference = REFERENCE,
    status
  } = {}) {
    const createdBySnapshot = {
      userId: 'fisher-1',
      displayName: 'Alex Fisher',
      vesselRole: null
    }
    const document = {
      ...structuredClone(newDraftExample),
      _id: id,
      catchRecordReference: reference,
      ownerUserId: 'fisher-1',
      status: status ?? 'SUBMITTED',
      version: 2,
      numberOfSubmissions: 1,
      createdBySnapshot,
      ...buildAdminSearchFields({
        catchRecordReference: reference,
        vessel: newDraftExample.vessel,
        createdBySnapshot
      })
    }
    delete document.id
    await db.collection(CATCH_RECORD_COLLECTION).insertOne(document)
  }

  const post = (payload, headers = {}, url = NOTES_URL) =>
    server.inject({
      method: 'POST',
      url,
      headers: { ...BEARER, ...headers },
      payload
    })

  const get = (url = NOTES_URL) =>
    server.inject({ method: 'GET', url, headers: BEARER })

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
    server.route(modules.routes.adminCatchRecords)
    await server.initialize()
    await seedRecord()
  })

  afterEach(async () => {
    await server.stop({ timeout: 0 })
    await Promise.all(
      [
        CATCH_RECORD_COLLECTION,
        'catch-record-notes',
        'catch-record-history',
        'catch-idempotency-claims'
      ].map((name) => db.collection(name).deleteMany({}))
    )
  })

  describe('authorization', () => {
    test.each([
      ['GET', 'catch-record.admin.read'],
      ['POST', 'catch-record.admin.note']
    ])(
      'Should require the capability and answer 403 when %s is not granted (a fisher token)',
      async (method, capabilityId) => {
        authorize.mockResolvedValue({
          outcome: AuthorizationOutcome.DENIED,
          reason: DenialReason.CAPABILITY_NOT_GRANTED
        })

        const response = await server.inject({
          method,
          url: NOTES_URL,
          headers: BEARER,
          payload: method === 'POST' ? { text: 'hello' } : undefined
        })

        expect(response.statusCode).toBe(403)
        expect(authorize.mock.calls[0][1].capabilityId).toBe(capabilityId)
        expect(await db.collection('catch-record-notes').countDocuments()).toBe(
          0
        )
      }
    )

    test('Should answer 401 without a bearer token', async () => {
      const response = await server.inject({ method: 'GET', url: NOTES_URL })

      expect(response.statusCode).toBe(401)
    })
  })

  describe('POST notes', () => {
    test('Should create a note with an author snapshot and append a NOTE_ADDED history event', async () => {
      const response = await post({ text: '  Called the skipper.  ' })
      const body = JSON.parse(response.payload)

      expect(response.statusCode).toBe(201)
      expect(body).toEqual({
        id: expect.any(String),
        sequence: 1,
        text: 'Called the skipper.',
        createdAt: expect.stringMatching(/Z$/),
        author: { id: 'owner-1', displayName: 'Sam Staff', role: 'MMO admin' }
      })
      expect(response.headers['cache-control']).toBe('no-store')

      const events = await db
        .collection('catch-record-history')
        .find({ catchRecordId: 'r-1' })
        .toArray()
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        eventType: 'NOTE_ADDED',
        ownerUserId: 'fisher-1',
        actor: { kind: 'staff', id: 'owner-1', displayName: 'Sam Staff' }
      })
      expect(JSON.stringify(events[0])).not.toContain('Called the skipper')
    })

    test.each([
      [{ text: '' }, 'REQUIRED'],
      [{ text: '   ' }, 'REQUIRED'],
      [{}, 'REQUIRED'],
      [undefined, 'REQUIRED'],
      [{ text: 42 }, 'REQUIRED'],
      [{ text: 'a'.repeat(2001) }, 'TOO_LONG'],
      [{ text: 'bad\u0000text' }, 'INVALID_STRUCTURE']
    ])('Should answer 422 for the invalid note %j', async (payload, code) => {
      const response = await post(payload)
      const body = JSON.parse(response.payload)

      expect(response.statusCode).toBe(422)
      expect(body.details[0]).toMatchObject({ path: 'text', code })
      expect(await db.collection('catch-record-notes').countDocuments()).toBe(0)
    })

    test('Should accept exactly 2000 characters and store markup inert', async () => {
      const text = '<b>x</b>'.padEnd(2000, 'y')

      const response = await post({ text })

      expect(response.statusCode).toBe(201)
      expect(JSON.parse(response.payload).text).toBe(text)
    })

    test('Should reject unknown payload fields so a caller cannot choose the author', async () => {
      const response = await post({ text: 'hi', author: { id: 'forged' } })

      expect(response.statusCode).toBe(400)
    })

    test('Should answer 404 for an unknown reference and for a never-submitted draft', async () => {
      await seedRecord({
        id: 'draft-1',
        reference: 'GBR-A-051026-000009',
        status: 'DRAFT'
      })
      await db
        .collection(CATCH_RECORD_COLLECTION)
        .updateOne({ _id: 'draft-1' }, { $set: { numberOfSubmissions: 0 } })

      const unknown = await post(
        { text: 'hi' },
        {},
        '/v1/admin/catch-records/GBR-A-051026-000008/notes'
      )
      const draft = await post(
        { text: 'hi' },
        {},
        '/v1/admin/catch-records/GBR-A-051026-000009/notes'
      )

      expect(unknown.statusCode).toBe(404)
      expect(draft.statusCode).toBe(404)
    })

    test('Should number notes per record without duplicates under concurrent writes', async () => {
      const responses = await Promise.all(
        Array.from({ length: 6 }, (_, index) => post({ text: `note ${index}` }))
      )

      expect(responses.map((response) => response.statusCode)).toEqual(
        Array(6).fill(201)
      )
      const sequences = responses
        .map((response) => JSON.parse(response.payload).sequence)
        .sort((a, b) => a - b)
      expect(sequences).toEqual([1, 2, 3, 4, 5, 6])
    })

    test('Should keep the sequence per record', async () => {
      await seedRecord({ id: 'r-2', reference: 'GBR-B-051026-000002' })

      await post({ text: 'one' })
      const other = await post(
        { text: 'first on r-2' },
        {},
        '/v1/admin/catch-records/GBR-B-051026-000002/notes'
      )

      expect(JSON.parse(other.payload).sequence).toBe(1)
    })

    test('Should replay the same note for the same idempotency key and not duplicate it or its history', async () => {
      const first = await post({ text: 'once' }, { 'idempotency-key': 'key-1' })
      const second = await post(
        { text: 'once' },
        { 'idempotency-key': 'key-1' }
      )

      expect(second.statusCode).toBe(201)
      expect(JSON.parse(second.payload)).toEqual(JSON.parse(first.payload))
      expect(await db.collection('catch-record-notes').countDocuments()).toBe(1)
      expect(await db.collection('catch-record-history').countDocuments()).toBe(
        1
      )
    })

    test('Should answer 409 when an idempotency key is reused for a different note', async () => {
      await post({ text: 'once' }, { 'idempotency-key': 'key-1' })

      const response = await post(
        { text: 'different' },
        { 'idempotency-key': 'key-1' }
      )

      expect(response.statusCode).toBe(409)
      expect(await db.collection('catch-record-notes').countDocuments()).toBe(1)
    })
  })

  describe('GET notes', () => {
    test('Should return notes newest first with the page envelope (AC-7.1)', async () => {
      await post({ text: 'one' })
      await post({ text: 'two' })
      await post({ text: 'three' })

      const response = await get()
      const body = JSON.parse(response.payload)

      expect(response.statusCode).toBe(200)
      expect(body.items.map((note) => note.sequence)).toEqual([3, 2, 1])
      expect(body.items.map((note) => note.text)).toEqual([
        'three',
        'two',
        'one'
      ])
      expect(body).toMatchObject({
        page: 1,
        pageSize: 50,
        totalItems: 3,
        totalPages: 1
      })
    })

    test('Should paginate without duplicates', async () => {
      for (const text of ['a', 'b', 'c', 'd', 'e']) {
        await post({ text })
      }

      const first = JSON.parse((await get(`${NOTES_URL}?pageSize=2`)).payload)
      const second = JSON.parse(
        (await get(`${NOTES_URL}?page=2&pageSize=2`)).payload
      )

      expect(first.items.map((note) => note.text)).toEqual(['e', 'd'])
      expect(second.items.map((note) => note.text)).toEqual(['c', 'b'])
      expect(second.totalPages).toBe(3)
    })

    test('Should answer an empty page for a record without notes and 400 for an invalid page size', async () => {
      const empty = JSON.parse((await get()).payload)
      const invalid = await get(`${NOTES_URL}?pageSize=101`)

      expect(empty).toMatchObject({ items: [], totalItems: 0, totalPages: 0 })
      expect(invalid.statusCode).toBe(400)
    })

    test('Should answer 404 for an unknown record', async () => {
      const response = await get(
        '/v1/admin/catch-records/GBR-A-051026-000008/notes'
      )

      expect(response.statusCode).toBe(404)
    })
  })

  test('Should not expose notes through the owner-scoped catch record document', async () => {
    await post({ text: 'staff only' })

    const stored = await db
      .collection(CATCH_RECORD_COLLECTION)
      .findOne({ _id: 'r-1' })

    expect(JSON.stringify(stored)).not.toContain('staff only')
  })
})
