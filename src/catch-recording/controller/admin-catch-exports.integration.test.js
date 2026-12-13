import { randomUUID } from 'node:crypto'

import { CATCH_ENTRIES_COLLECTION } from '#/catch-recording/persistence/catch-entries-collection.js'
import { CATCH_RECORD_COLLECTION } from '#/catch-recording/persistence/catch-record-collection.js'
import { buildAdminSearchFields } from '#/catch-recording/domain/admin-search-text.js'
import { listCatchNotesForRecords } from '#/catch-recording/persistence/catch-notes-persistence.js'
import { newDraftExample } from '#/catch-recording/domain/__fixtures__/canonical-catch-record.fixtures.js'

const TIME_ZONE = 'Europe/London'
const ENTRY_COUNT = 1200

function recordDocument(index) {
  const reference = `GBR-X${index}-051026-${String(index).padStart(6, '0')}`
  const vessel = { ...newDraftExample.vessel, nameSnapshot: `Vessel ${index}` }
  const createdBySnapshot = { userId: 'user-1', displayName: 'Alex Fisher' }

  return {
    _id: randomUUID(),
    catchRecordReference: reference,
    status: 'SUBMITTED',
    numberOfSubmissions: 1,
    vessel,
    createdBySnapshot,
    trip: { dateStarted: '2026-10-05', dateEnded: '2026-10-05' },
    ...buildAdminSearchFields({
      catchRecordReference: reference,
      vessel,
      createdBySnapshot
    })
  }
}

describe('#admin-catch-exports (MongoDB integration)', () => {
  let server
  let db
  let controller

  const exportRecords = (overrides = {}) =>
    controller.exportAdminCatchRecords({
      db,
      query: {},
      maxRows: 1000,
      timeZone: TIME_ZONE,
      onExported: () => {},
      ...overrides
    })

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')
    controller = await import('./admin-catch-exports.js')
    server = await createServer()
    await server.initialize()
    db = server.db
  })

  afterAll(async () => {
    await server.stop({ timeout: 1000 })
  })

  afterEach(async () => {
    await Promise.all(
      [
        CATCH_RECORD_COLLECTION,
        CATCH_ENTRIES_COLLECTION,
        'catch-record-notes'
      ].map((name) => db.collection(name).deleteMany({}))
    )
  })

  test('Should emit the header first and then one chunk per row, never one buffered body', async () => {
    await db
      .collection(CATCH_RECORD_COLLECTION)
      .insertMany(
        Array.from({ length: 25 }, (_, index) => recordDocument(index))
      )

    const { stream } = await exportRecords()
    const chunks = []
    for await (const chunk of stream) {
      chunks.push(chunk.toString())
    }

    expect(chunks).toHaveLength(26)
    expect(chunks[0]).toMatch(/^Trip ID,Trip start date/)
    expect(chunks.slice(1).every((chunk) => chunk.endsWith('\r\n'))).toBe(true)
  })

  test('Should report the rows that actually left the service when the consumer abandons the stream', async () => {
    await db
      .collection(CATCH_RECORD_COLLECTION)
      .insertMany(
        Array.from({ length: 400 }, (_, index) => recordDocument(index))
      )
    const onExported = vi.fn()

    const { stream } = await exportRecords({ onExported })
    // The header chunk only, then the client goes away
    const iterator = stream[Symbol.asyncIterator]()
    const { value: firstChunk } = await iterator.next()
    expect(firstChunk.toString()).toMatch(/^Trip ID/)
    await iterator.return()
    await vi.waitFor(() => expect(onExported).toHaveBeenCalled())

    expect(onExported).toHaveBeenCalledOnce()
    expect(onExported).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'catch-records',
        filterNames: [],
        completed: false
      })
    )
    // The read-ahead buffer is bounded, so an abandoned export never drains every matching row
    expect(onExported.mock.calls[0][0].rowCount).toBeLessThan(400)
  })

  test('Should stream entries across several batches with the notes read per batch, not per row', async () => {
    const recordIds = Array.from(
      { length: ENTRY_COUNT },
      (_, index) => `r-${index}`
    )
    await db.collection(CATCH_ENTRIES_COLLECTION).insertMany(
      recordIds.map((recordId, index) => ({
        _id: `${recordId}:1:1`,
        recordId,
        reference: `GBR-E-051026-${String(index).padStart(6, '0')}`,
        tripEndDate: '2026-10-05',
        species: { faoCode: 'COD', name: 'Cod' },
        numberOfSubmissions: 1
      }))
    )
    await db.collection('catch-record-notes').insertOne({
      _id: 'n-1',
      catchRecordId: 'r-1199',
      sequence: 1,
      text: 'Last row note',
      createdAt: '2026-10-06T09:00:00Z',
      author: { id: 's-1', displayName: 'Sam', role: null }
    })
    const onExported = vi.fn()

    const { stream } = await controller.exportAdminCatchEntries({
      db,
      query: {},
      maxRows: 5000,
      timeZone: TIME_ZONE,
      facetCacheTtlSeconds: 0,
      onExported
    })
    const lines = []
    for await (const chunk of stream) {
      lines.push(chunk.toString())
    }

    expect(lines).toHaveLength(ENTRY_COUNT + 1)
    expect(lines.filter((line) => line.includes('Last row note'))).toHaveLength(
      1
    )
    expect(onExported).toHaveBeenCalledWith(
      expect.objectContaining({ rowCount: ENTRY_COUNT, completed: true })
    )
  })

  test('Should hard-limit the entries file to the cap if rows were added after the probe', async () => {
    await db.collection(CATCH_ENTRIES_COLLECTION).insertMany(
      Array.from({ length: 5 }, (_, index) => ({
        _id: `r-${index}:1:1`,
        recordId: `r-${index}`,
        reference: `GBR-E-051026-00000${index}`,
        tripEndDate: '2026-10-05'
      }))
    )

    await expect(
      controller.exportAdminCatchEntries({
        db,
        query: {},
        maxRows: 4,
        timeZone: TIME_ZONE,
        facetCacheTtlSeconds: 0,
        onExported: () => {}
      })
    ).rejects.toMatchObject({ code: 'EXPORT_TOO_LARGE' })
  })

  test('Should reject an unbounded or malformed notes lookup', async () => {
    await expect(
      listCatchNotesForRecords(db, {
        catchRecordIds: Array.from({ length: 1001 }, (_, index) => `r-${index}`)
      })
    ).rejects.toThrow(TypeError)
    await expect(
      listCatchNotesForRecords(db, { catchRecordIds: [{ $ne: null }] })
    ).rejects.toThrow(TypeError)
    expect(await listCatchNotesForRecords(db, { catchRecordIds: [] })).toEqual(
      new Map()
    )
  })
})
