import { randomUUID } from 'node:crypto'

import { buildAdminSearchFields } from '../domain/admin-search-text.js'
import { CATCH_RECORD_COLLECTION } from './catch-record-collection.js'
import {
  findSubmittedCatchRecordByReference,
  hasMoreSubmittedCatchRecordsThan,
  searchSubmittedCatchRecords,
  streamSubmittedCatchRecords
} from './catch-admin-persistence.js'
import { buildAdminSearchFilter } from './catch-admin-query.js'
import { newDraftExample } from '../domain/__fixtures__/canonical-catch-record.fixtures.js'

let sequence = 0

function seedDocument({
  vesselName = 'EXAMPLE VESSEL',
  pln = 'PH123',
  rss = 'RSS123456',
  creatorName = 'Alex Fisher',
  creatorId = 'user-1',
  tripEnd = '2026-10-05',
  numberOfSubmissions = 1,
  lateSubmission = false,
  channel = 'app',
  status = 'SUBMITTED',
  adminPort = { code: 'PLY', name: 'Plymouth' },
  vesselId = `vessel-${randomUUID()}`
} = {}) {
  sequence += 1
  const reference = `GBR-TEST${sequence}-051026-${String(sequence).padStart(6, '0')}`
  const vessel = {
    id: vesselId,
    nameSnapshot: vesselName,
    externalMarkSnapshot: pln,
    rssSnapshot: rss,
    administrationSnapshot: 'England',
    adminPortSnapshot: adminPort
  }
  const createdBySnapshot = {
    userId: creatorId,
    displayName: creatorName,
    vesselRole: null
  }
  const id = randomUUID()

  return {
    _id: id,
    ...structuredClone(newDraftExample),
    id: undefined,
    catchRecordReference: reference,
    ownerUserId: `owner-${randomUUID()}`,
    status,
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
    ...buildAdminSearchFields({
      catchRecordReference: reference,
      vessel,
      createdBySnapshot
    })
  }
}

describe('#catch-admin-persistence (MongoDB integration)', () => {
  let server
  let db

  const seed = async (...overrides) => {
    const documents = overrides.map(seedDocument)
    await db.collection(CATCH_RECORD_COLLECTION).insertMany(
      documents.map((document) => {
        delete document.id
        return document
      })
    )
    return documents
  }

  const search = (criteria = {}, paging = {}) =>
    searchSubmittedCatchRecords(db, {
      criteria,
      page: 1,
      pageSize: 50,
      ...paging
    })

  const references = (result) =>
    result.rows.map((row) => row.catchRecordReference)

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')
    server = await createServer()
    await server.initialize()
    db = server.db
  })

  afterAll(async () => {
    await server.stop({ timeout: 1000 })
  })

  afterEach(async () => {
    await db.collection(CATCH_RECORD_COLLECTION).deleteMany({})
  })

  test('Should never return a record that has never been submitted', async () => {
    const [submitted] = await seed(
      {},
      { numberOfSubmissions: 0, status: 'DRAFT' }
    )

    const result = await search()

    expect(references(result)).toEqual([submitted.catchRecordReference])
    expect(result.totalItems).toBe(1)
  })

  test('AC-3.1 Should find a vessel by contains text irrespective of owner', async () => {
    const [quatro, other, second] = await seed(
      { vesselName: 'Quatro' },
      { vesselName: 'Another Boat' },
      { vesselName: 'QUATRO II' }
    )

    const result = await search({ s: 'quatro' })

    expect(references(result).sort()).toEqual(
      [quatro, second].map((record) => record.catchRecordReference).sort()
    )
    expect(references(result)).not.toContain(other.catchRecordReference)
  })

  test('Should match a Trip ID with or without punctuation and a PLN or RSS number', async () => {
    const [record] = await seed({ pln: 'PH-123', rss: 'C20123' }, {})

    for (const term of [
      record.catchRecordReference,
      record.catchRecordReference.toLowerCase(),
      'ph123',
      'c20123'
    ]) {
      expect(references(await search({ s: term }))).toContain(
        record.catchRecordReference
      )
    }
  })

  test('Should never interpret a term as a regular expression', async () => {
    await seed({ vesselName: 'Quatro' })

    expect((await search({ s: 'qu.tro' })).rows).toEqual([])
  })

  test('Should not match grams that are present but not contiguous', async () => {
    await seed({ vesselName: 'abcxbcd' })

    expect((await search({ s: 'abcd' })).rows).toEqual([])
    expect((await search({ s: 'bcd' })).rows).toHaveLength(1)
  })

  test('Should accept a short term when a structured filter narrows the search', async () => {
    const [match] = await seed({ vesselName: 'Ab Cd', tripEnd: '2026-01-01' })

    const result = await search({ s: 'ab', tripEndFrom: '2026-01-01' })

    expect(references(result)).toEqual([match.catchRecordReference])
  })

  test('AC-3.2 Should AND the status and channel filters', async () => {
    const [amendedHelpline] = await seed(
      { numberOfSubmissions: 2, channel: 'helpline' },
      { numberOfSubmissions: 2, channel: 'app' },
      { numberOfSubmissions: 1, channel: 'helpline' }
    )

    const result = await search({ status: ['amended'], channel: ['helpline'] })

    expect(references(result)).toEqual([amendedHelpline.catchRecordReference])
  })

  test('AC-3.3 Should list one creator newest trip end date first', async () => {
    const [oldest, newest, middle] = await seed(
      { creatorId: 'u-1238', tripEnd: '2026-01-01' },
      { creatorId: 'u-1238', tripEnd: '2026-03-01' },
      { creatorId: 'u-1238', tripEnd: '2026-02-01' },
      { creatorId: 'someone-else', tripEnd: '2026-04-01' }
    )

    const result = await search({ createdByUserId: 'u-1238' })

    expect(references(result)).toEqual(
      [newest, middle, oldest].map((record) => record.catchRecordReference)
    )
  })

  test('AC-3.5 Should treat late as one submission and late, excluding a later-amended late record', async () => {
    const [late, , lateThenAmended] = await seed(
      { numberOfSubmissions: 1, lateSubmission: true },
      { numberOfSubmissions: 1, lateSubmission: false },
      { numberOfSubmissions: 2, lateSubmission: true }
    )

    const result = await search({ status: ['late'] })

    expect(references(result)).toEqual([late.catchRecordReference])

    const amended = await search({ status: ['amended'] })
    expect(amended.rows).toHaveLength(1)
    expect(amended.rows[0]).toMatchObject({
      catchRecordReference: lateThenAmended.catchRecordReference,
      lateSubmission: true
    })
  })

  test('Should match a status label in free text', async () => {
    const [late] = await seed(
      { numberOfSubmissions: 1, lateSubmission: true, vesselName: 'Alpha' },
      { numberOfSubmissions: 1, lateSubmission: false, vesselName: 'Bravo' }
    )

    const result = await search({ s: 'late' })

    expect(references(result)).toEqual([late.catchRecordReference])
  })

  test('Should filter by vessel, creator and admin port text and by exact vessel id', async () => {
    const [match] = await seed(
      {
        vesselName: 'Sea Hawk',
        creatorName: 'Jo Bloggs',
        adminPort: { code: 'NEW', name: 'Newlyn' },
        vesselId: 'v-exact'
      },
      { vesselName: 'Other', creatorName: 'Someone', vesselId: 'v-other' }
    )

    for (const criteria of [
      { vessel: 'hawk' },
      { createdBy: 'bloggs' },
      { adminPort: 'newl' },
      { adminPort: 'new' },
      { vesselId: 'v-exact' }
    ]) {
      expect(references(await search(criteria))).toEqual([
        match.catchRecordReference
      ])
    }
  })

  test('Should apply inclusive trip end date bounds', async () => {
    const [from, , to] = await seed(
      { tripEnd: '2026-02-01' },
      { tripEnd: '2026-02-15' },
      { tripEnd: '2026-03-01' },
      { tripEnd: '2026-01-31' }
    )

    const result = await search({
      tripEndFrom: '2026-02-01',
      tripEndTo: '2026-03-01'
    })

    expect(references(result)).toEqual(
      expect.arrayContaining([
        from.catchRecordReference,
        to.catchRecordReference
      ])
    )
    expect(result.totalItems).toBe(3)
  })

  test('Should paginate with a stable total and order, and reverse a sort', async () => {
    await seed(
      { tripEnd: '2026-01-01', vesselName: 'B' },
      { tripEnd: '2026-01-02', vesselName: 'A' },
      { tripEnd: '2026-01-03', vesselName: 'C' }
    )

    const first = await search({}, { page: 1, pageSize: 2 })
    const second = await search({}, { page: 2, pageSize: 2 })

    expect(first.totalItems).toBe(3)
    expect(first.rows.map((row) => row.trip.dateEnded)).toEqual([
      '2026-01-03',
      '2026-01-02'
    ])
    expect(second.rows.map((row) => row.trip.dateEnded)).toEqual(['2026-01-01'])

    const byName = await search({}, { sort: 'vesselName' })
    expect(byName.rows.map((row) => row.vessel.nameSnapshot)).toEqual([
      'A',
      'B',
      'C'
    ])
    const byNameDescending = await search({}, { sort: '-vesselName' })
    expect(byNameDescending.rows.map((row) => row.vessel.nameSnapshot)).toEqual(
      ['C', 'B', 'A']
    )
  })

  test('Should break ties deterministically by reference', async () => {
    await seed({ tripEnd: '2026-01-01' }, { tripEnd: '2026-01-01' })

    const ascending = references(await search())
    const reversed = references(await search({}, { sort: '-tripEndDate' }))

    expect(ascending).toEqual([...ascending].sort())
    expect(reversed).toEqual([...reversed].sort().reverse())
  })

  test('Should return the explicit list-row projection only', async () => {
    await seed({})

    const [row] = (await search()).rows

    expect(Object.keys(row).sort()).toEqual(
      [
        'catchRecordReference',
        'channel',
        'createdAt',
        'createdBySnapshot',
        'id',
        'lateSubmission',
        'numberOfSubmissions',
        'receivedAt',
        'retainedCatch',
        'status',
        'trip',
        'vessel'
      ].sort()
    )
    expect(row.gears).toBeUndefined()
    expect(row.searchText).toBeUndefined()
    expect(Object.keys(row.trip).sort()).toEqual(['dateEnded', 'dateStarted'])
  })

  test('Should serve a trigram contains query from an index, not a collection scan', async () => {
    await seed({ vesselName: 'Quatro' })
    const filter = buildAdminSearchFilter({ s: 'quatro' })

    const plan = await db
      .collection(CATCH_RECORD_COLLECTION)
      .find(filter)
      .explain('queryPlanner')

    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('IXSCAN')
  })

  describe('findSubmittedCatchRecordByReference', () => {
    test('Should return a submitted record by its exact reference regardless of owner', async () => {
      const [record] = await seed({})

      const found = await findSubmittedCatchRecordByReference(db, {
        reference: record.catchRecordReference
      })

      expect(found).toMatchObject({
        catchRecordReference: record.catchRecordReference,
        numberOfSubmissions: 1
      })
      expect(found.searchText).toBeUndefined()
    })

    test('Should return null for an unknown reference and for a never-submitted draft', async () => {
      const [draft] = await seed({ numberOfSubmissions: 0, status: 'DRAFT' })

      expect(
        await findSubmittedCatchRecordByReference(db, {
          reference: draft.catchRecordReference
        })
      ).toBeNull()
      expect(
        await findSubmittedCatchRecordByReference(db, {
          reference: 'GBR-UNKNOWN-000000-000000'
        })
      ).toBeNull()
    })

    test('Should reject a non-string reference before any query', async () => {
      await expect(
        findSubmittedCatchRecordByReference(db, { reference: { $ne: null } })
      ).rejects.toThrow(TypeError)
    })
  })
  describe('export streaming (F-9)', () => {
    const collectStream = async (params) => {
      const rows = []
      for await (const row of streamSubmittedCatchRecords(db, params)) {
        rows.push(row)
      }
      return rows
    }

    test('Should hard-limit the stream to the cap even when more rows match', async () => {
      await seed({}, {}, {}, {})

      expect(await collectStream({ criteria: {}, limit: 3 })).toHaveLength(3)
      expect(await collectStream({ criteria: {}, limit: 10 })).toHaveLength(4)
    })

    test('Should stream nothing, never everything, for a zero cap', async () => {
      await seed({}, {})

      expect(await collectStream({ criteria: {}, limit: 0 })).toHaveLength(0)
    })

    test('Should read lazily, closing the cursor when the consumer stops early', async () => {
      await seed({}, {}, {})
      const stream = streamSubmittedCatchRecords(db, {
        criteria: {},
        limit: 3
      })

      const first = await stream.next()
      await stream.return()

      expect(first.done).toBe(false)
      expect(first.value.catchRecordReference).toMatch(/^GBR-TEST/)
    })

    test('Should never stream a never-submitted record', async () => {
      await seed({}, { numberOfSubmissions: 0, status: 'DRAFT' })

      expect(await collectStream({ criteria: {}, limit: 10 })).toHaveLength(1)
    })

    test.each([
      [2, true],
      [3, false],
      [4, false]
    ])(
      'Should report overflow only when more than the cap match (cap %i)',
      async (limit, expected) => {
        await seed({}, {}, {})

        expect(
          await hasMoreSubmittedCatchRecordsThan(db, { criteria: {}, limit })
        ).toBe(expected)
      }
    )

    test('Should reject a cap that is not a non-negative integer', async () => {
      await expect(
        hasMoreSubmittedCatchRecordsThan(db, { criteria: {}, limit: -1 })
      ).rejects.toThrow(TypeError)
    })
  })
})
