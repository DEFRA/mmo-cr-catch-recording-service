import {
  CATCH_ENTRIES_COLLECTION,
  getCatchEntriesCollection
} from './catch-entries-collection.js'
import {
  findSubmittedRecordIdsForSearch,
  listCatchEntryVocabulary,
  searchCatchEntries,
  syncCatchEntriesForRecord
} from './catch-entries-persistence.js'

function entry(recordId, suffix, overrides = {}) {
  return {
    _id: `${recordId}:${suffix}`,
    recordId,
    reference: `REF-${recordId}`,
    gearSequence: 1,
    tripEndDate: '2026-10-05',
    species: { id: 's1', name: 'Scallops', faoCode: 'SCR' },
    gear: { id: 'g1', name: 'Dredge' },
    departurePort: { code: 'PLY', name: 'Plymouth' },
    returnPort: { code: 'NEW', name: 'Newlyn' },
    adminPort: { code: 'PLY', name: 'Plymouth' },
    weightKg: 5,
    numberOfSubmissions: 1,
    ...overrides
  }
}

describe('#catch-entries-persistence (MongoDB integration)', () => {
  let server
  let db

  const stored = (recordId) =>
    getCatchEntriesCollection(db).find({ recordId }).sort({ _id: 1 }).toArray()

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
    await db.collection(CATCH_ENTRIES_COLLECTION).deleteMany({})
    await db.collection('catch-records').deleteMany({})
  })

  describe('syncCatchEntriesForRecord', () => {
    test('Should store the entries and be safe to repeat', async () => {
      const entries = [entry('r1', '1:1'), entry('r1', '1:2')]

      await syncCatchEntriesForRecord(db, { recordId: 'r1', entries })
      const second = await syncCatchEntriesForRecord(db, {
        recordId: 'r1',
        entries
      })

      expect(second).toStrictEqual({ written: 2, removed: 0 })
      expect(await stored('r1')).toHaveLength(2)
    })

    test('Should replace the superseded version and remove entries that no longer exist', async () => {
      await syncCatchEntriesForRecord(db, {
        recordId: 'r1',
        entries: [entry('r1', '1:1'), entry('r1', '1:2')]
      })
      await syncCatchEntriesForRecord(db, {
        recordId: 'r2',
        entries: [entry('r2', '1:1')]
      })

      const result = await syncCatchEntriesForRecord(db, {
        recordId: 'r1',
        entries: [entry('r1', '1:1', { weightKg: 9 })]
      })

      expect(result).toStrictEqual({ written: 1, removed: 1 })
      const remaining = await stored('r1')
      expect(remaining.map((row) => row.weightKg)).toStrictEqual([9])
      expect(await stored('r2')).toHaveLength(1)
    })

    test('Should remove every entry when the new version has none', async () => {
      await syncCatchEntriesForRecord(db, {
        recordId: 'r1',
        entries: [entry('r1', '1:1')]
      })

      await syncCatchEntriesForRecord(db, { recordId: 'r1', entries: [] })

      expect(await stored('r1')).toHaveLength(0)
    })

    test('Should refuse an entry that belongs to a different record', async () => {
      await expect(
        syncCatchEntriesForRecord(db, {
          recordId: 'r1',
          entries: [entry('r2', '1:1')]
        })
      ).rejects.toThrow(TypeError)
    })
  })

  describe('searchCatchEntries', () => {
    beforeEach(async () => {
      await syncCatchEntriesForRecord(db, {
        recordId: 'r1',
        entries: [
          entry('r1', '1:1', { weightKg: 3 }),
          entry('r1', '1:2', { weightKg: 8, species: { name: 'Cod' } })
        ]
      })
    })

    test('Should filter, count and page', async () => {
      const result = await searchCatchEntries(db, {
        criteria: { weightMin: 5 },
        sort: '-weightKg',
        page: 1,
        pageSize: 1
      })

      expect(result.totalItems).toBe(1)
      expect(result.rows[0].weightKg).toBe(8)
      expect(result.rows[0]).not.toHaveProperty('recordId')
    })

    test('Should refuse an invalid page or an over-large page size', async () => {
      await expect(
        searchCatchEntries(db, { criteria: {}, page: 0, pageSize: 10 })
      ).rejects.toThrow(TypeError)
      await expect(
        searchCatchEntries(db, { criteria: {}, page: 1, pageSize: 1000 })
      ).rejects.toThrow()
    })
  })

  describe('listCatchEntryVocabulary', () => {
    test('Should list the distinct keyed values and skip entries with no key', async () => {
      await syncCatchEntriesForRecord(db, {
        recordId: 'r1',
        entries: [
          entry('r1', '1:1'),
          entry('r1', '1:2'),
          entry('r1', '1:3', { species: { name: 'Unknown', faoCode: null } })
        ]
      })

      const species = await listCatchEntryVocabulary(db, {
        vocabulary: 'species'
      })
      const ports = await listCatchEntryVocabulary(db, {
        vocabulary: 'departurePort'
      })

      expect(species).toStrictEqual([{ key: 'SCR', name: 'Scallops' }])
      expect(ports).toStrictEqual([{ key: 'PLY', name: 'Plymouth' }])
    })

    test('Should refuse an unknown vocabulary', async () => {
      await expect(
        listCatchEntryVocabulary(db, { vocabulary: 'password' })
      ).rejects.toThrow(TypeError)
    })
  })

  describe('findSubmittedRecordIdsForSearch', () => {
    test('Should return the matching submitted record ids', async () => {
      await db.collection('catch-records').insertMany([
        {
          _id: 'a',
          catchRecordReference: 'REF-A',
          numberOfSubmissions: 1,
          trip: { dateEnded: '2026-10-05' }
        },
        {
          _id: 'b',
          catchRecordReference: 'REF-B',
          numberOfSubmissions: 0,
          trip: { dateEnded: '2026-10-05' }
        }
      ])

      const result = await findSubmittedRecordIdsForSearch(db, {
        criteria: { tripEndFrom: '2026-10-01' }
      })

      expect(result.tooBroad).toBe(false)
      expect(result.recordIds).toStrictEqual(['a'])
    })
  })
})
