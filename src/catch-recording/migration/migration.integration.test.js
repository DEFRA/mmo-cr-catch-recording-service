import {
  ARTIFACT_TYPES,
  buildArtifactKey
} from '#/catch-recording/artifact/artifact-keys.js'
import { createBackfillGaps } from './admin-metadata-plan.js'
import {
  createVesselAdditionsResolver,
  runAdminMetadataBackfill
} from './admin-metadata-backfill.js'
import { runCatchEntriesRebuild } from './catch-entries-rebuild.js'
import { runHistorySequenceBackfill } from './history-sequence-backfill.js'
import { runPreflight } from './preflight.js'
import { runReconciliation } from './reconciliation.js'

const OWNER = 'owner-1'
const OPTIONS = { dryRun: false, batchSize: 2 }

const snapshotJson = (overrides = {}) => ({
  numberOfSubmissions: 1,
  vessel: { id: 'v1', nameSnapshot: 'Sea Star', rssSnapshot: 'RSS1' },
  trip: { dateEnded: '2026-10-05' },
  gears: [
    {
      gear: { id: 'g1', nameSnapshot: 'Dredge' },
      speciesCaught: [
        { id: 's1', nameSnapshot: 'Scallops', weightAboveMinimumKg: 4 },
        { id: 's2', nameSnapshot: 'Cod', weightAboveMinimumKg: null }
      ]
    }
  ],
  ...overrides
})

describe('#admin migration tooling (MongoDB integration)', () => {
  let server
  let db
  let store
  let userLookup

  const records = () => db.collection('catch-records')
  const history = () => db.collection('catch-record-history')

  async function seedRecord(id, overrides = {}) {
    const { withSnapshot = true, ...rest } = overrides
    const record = {
      _id: id,
      catchRecordReference: `GBR-A-051026-${id}`,
      ownerUserId: OWNER,
      version: 3,
      numberOfSubmissions: 1,
      submittedAt: '2026-10-06T10:00:00.000Z',
      vessel: { id: 'v1', nameSnapshot: 'Sea Star', rssSnapshot: 'RSS1' },
      artifacts: withSnapshot
        ? [
            {
              submissionNumber: 1,
              type: ARTIFACT_TYPES.JSON_SNAPSHOT,
              contentType: 'application/json',
              contentLength: 10,
              checksum: 'x'
            }
          ]
        : [],
      ...rest
    }
    await records().insertOne(record)
    if (withSnapshot) {
      store.set(
        buildArtifactKey({
          catchRecordId: id,
          submissionNumber: 1,
          type: ARTIFACT_TYPES.JSON_SNAPSHOT
        }),
        JSON.stringify(snapshotJson())
      )
    }
  }

  const artifactStore = () => ({
    retrieveArtifact: async (key) => {
      if (!store.has(key)) {
        throw new Error('not found')
      }
      return { body: Buffer.from(store.get(key)) }
    }
  })

  const runBackfill = (options = OPTIONS, extra = {}) =>
    runAdminMetadataBackfill({
      db,
      artifactStore: artifactStore(),
      userLookup,
      resolveVesselAdditions: createVesselAdditionsResolver({
        getVesselById: async () => ({
          identifiers: { registrationNumber: 'RSS1', externalMark: 'PH1' },
          name: 'Sea Star',
          lengthOverallMetres: 8,
          administration: 'England',
          adminPort: { code: 'PLY', name: 'Plymouth' }
        })
      }),
      options,
      ...extra
    })

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')
    server = await createServer()
    await server.initialize()
    db = server.db
  })

  afterAll(async () => {
    await server.stop({ timeout: 1000 })
  })

  beforeEach(() => {
    store = new Map()
    userLookup = {
      available: true,
      lookup: vi.fn(async (ids) => ({
        names: new Map(ids.map((id) => [id, 'Ada Lovelace'])),
        failedRequests: 0
      }))
    }
  })

  afterEach(async () => {
    await records().deleteMany({})
    await history().deleteMany({})
    await db.collection('catch-entries').deleteMany({})
  })

  describe('runAdminMetadataBackfill', () => {
    test('Should back-fill submitted records only and be safe to repeat', async () => {
      await seedRecord('r1')
      await seedRecord('r2', { numberOfSubmissions: 0, submittedAt: undefined })
      await history().insertMany([
        {
          catchRecordId: 'r1',
          eventType: 'SUBMITTED',
          timestamp: '2026-10-06T09:59:00.000Z',
          metadata: { submissionNumber: 1 }
        }
      ])

      const first = await runBackfill()
      const second = await runBackfill()

      expect(first).toMatchObject({ scanned: 1, updated: 1, failed: 0 })
      expect(second).toMatchObject({ scanned: 0, updated: 0 })
      const stored = await records().findOne({ _id: 'r1' })
      expect(stored).toMatchObject({
        adminMetadataVersion: 1,
        channel: 'app',
        lateSubmission: false,
        retainedCatch: true,
        receivedAt: '2026-10-06T09:59:00.000Z',
        createdBySnapshot: { userId: OWNER, displayName: 'Ada Lovelace' },
        version: 3
      })
      expect(stored.vessel).toMatchObject({
        administrationSnapshot: 'England',
        adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
      })
      expect(stored.submissions).toHaveLength(1)
      expect(stored.searchTrigrams.length).toBeGreaterThan(0)
      expect(await records().findOne({ _id: 'r2' })).not.toHaveProperty(
        'adminMetadataVersion'
      )
    })

    test('Should write nothing on a dry run but report what it would change', async () => {
      await seedRecord('r1')

      const report = await runBackfill({ ...OPTIONS, dryRun: true })

      expect(report).toMatchObject({ dryRun: true, wouldUpdate: 1, updated: 0 })
      expect(await records().findOne({ _id: 'r1' })).not.toHaveProperty(
        'adminMetadataVersion'
      )
    })

    test('Should resume after a given _id and cover every batch', async () => {
      for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) {
        await seedRecord(id)
      }

      const resumed = await runBackfill({ ...OPTIONS, afterId: 'r2' })
      const remainder = await runBackfill()

      expect(resumed).toMatchObject({ scanned: 3, updated: 3, lastId: 'r5' })
      expect(remainder).toMatchObject({ scanned: 2, updated: 2 })
      expect(await records().countDocuments({ adminMetadataVersion: 1 })).toBe(
        5
      )
    })

    test('Should back-fill a single record with --record', async () => {
      await seedRecord('r1')
      await seedRecord('r2')

      const report = await runBackfill({ ...OPTIONS, recordId: 'r2' })

      expect(report).toMatchObject({ scanned: 1, updated: 1 })
      expect(await records().findOne({ _id: 'r1' })).not.toHaveProperty(
        'adminMetadataVersion'
      )
    })

    test('Should let a concurrent live write win and pick the record up on the next run', async () => {
      await seedRecord('r1')
      userLookup.lookup = vi.fn(async () => {
        // A live submission commits between the read and the update
        await records().updateOne({ _id: 'r1' }, { $inc: { version: 1 } })
        return { names: new Map(), failedRequests: 0 }
      })

      const first = await runBackfill()
      userLookup.lookup = vi.fn(async () => ({
        names: new Map(),
        failedRequests: 0
      }))
      const second = await runBackfill()

      expect(first).toMatchObject({
        updated: 0,
        skippedConcurrent: 1,
        failed: 0
      })
      expect(second).toMatchObject({ updated: 1, skippedConcurrent: 0 })
    })

    test('Should keep going after one record fails and report it without internals', async () => {
      await seedRecord('r1')
      await seedRecord('r2')
      let calls = 0
      const resolver = async () => {
        calls += 1
        if (calls === 1) {
          throw new Error('secret-bearing detail')
        }
        return null
      }

      const report = await runAdminMetadataBackfill({
        db,
        artifactStore: artifactStore(),
        userLookup,
        resolveVesselAdditions: resolver,
        options: OPTIONS
      })

      expect(report).toMatchObject({ scanned: 2, updated: 1, failed: 1 })
      expect(report.failures).toStrictEqual([{ id: 'r1', error: 'Error' }])
      expect(JSON.stringify(report)).not.toContain('secret-bearing')
    })

    test('Should store null and count each gap when external data is missing', async () => {
      await seedRecord('r1', { withSnapshot: false })
      userLookup = {
        available: false,
        lookup: async () => ({ names: new Map(), failedRequests: 0 })
      }

      const report = await runAdminMetadataBackfill({
        db,
        artifactStore: artifactStore(),
        userLookup,
        resolveVesselAdditions: createVesselAdditionsResolver(null),
        options: OPTIONS
      })

      expect(report.gaps).toMatchObject({
        ...createBackfillGaps(),
        displayNameUnresolved: 1,
        snapshotUnavailable: 1,
        vesselSnapshotUnavailable: 1
      })
      expect(await records().findOne({ _id: 'r1' })).toMatchObject({
        adminMetadataVersion: 1,
        retainedCatch: null,
        createdBySnapshot: { displayName: null }
      })
    })

    test('Should report progress per batch', async () => {
      await seedRecord('r1')
      const onBatch = vi.fn()

      await runBackfill(OPTIONS, { onBatch })

      expect(onBatch).toHaveBeenCalledTimes(1)
    })
  })

  describe('createVesselAdditionsResolver', () => {
    test('Should ask Reference Data once per vessel and cache a failure as unavailable', async () => {
      const getVesselById = vi.fn().mockRejectedValueOnce(new Error('down'))
      const resolve = createVesselAdditionsResolver({ getVesselById })

      expect(await resolve('v1')).toBeNull()
      expect(await resolve('v1')).toBeNull()
      expect(await resolve(undefined)).toBeNull()
      expect(getVesselById).toHaveBeenCalledTimes(1)
    })
  })

  describe('runHistorySequenceBackfill', () => {
    const event = (id, catchRecordId, timestamp, extra = {}) => ({
      _id: id,
      catchRecordId,
      eventType: 'SUBMITTED',
      timestamp,
      ...extra
    })

    test('Should sequence legacy events in timestamp order after the existing ones', async () => {
      await seedRecord('r1', { historySequence: 1 })
      await history().insertMany([
        event('e-live', 'r1', '2026-10-09T00:00:00.000Z', { sequence: 1 }),
        event('e-b', 'r1', '2026-10-02T00:00:00.000Z'),
        event('e-a', 'r1', '2026-10-01T00:00:00.000Z')
      ])

      const report = await runHistorySequenceBackfill({ db, options: OPTIONS })
      const repeat = await runHistorySequenceBackfill({ db, options: OPTIONS })

      expect(report).toMatchObject({ eventsSequenced: 2, failed: 0 })
      expect(repeat).toMatchObject({
        eventsSequenced: 0,
        recordsWithLegacyEvents: 0
      })
      const sequences = Object.fromEntries(
        (await history().find({}).toArray()).map((e) => [e._id, e.sequence])
      )
      expect(sequences).toStrictEqual({ 'e-live': 1, 'e-a': 2, 'e-b': 3 })
      expect((await records().findOne({ _id: 'r1' })).historySequence).toBe(3)
    })

    test('Should start the counter for a record that never had one', async () => {
      await seedRecord('r1')
      await history().insertMany([
        event('e-b', 'r1', '2026-10-02T00:00:00.000Z'),
        event('e-a', 'r1', '2026-10-01T00:00:00.000Z')
      ])

      await runHistorySequenceBackfill({ db, options: OPTIONS })

      expect((await history().findOne({ _id: 'e-a' })).sequence).toBe(1)
      expect((await history().findOne({ _id: 'e-b' })).sequence).toBe(2)
    })

    test('Should change nothing on a dry run and count events without a record', async () => {
      await seedRecord('r1')
      await history().insertMany([
        event('e1', 'r1', '2026-10-01T00:00:00.000Z')
      ])

      const dry = await runHistorySequenceBackfill({
        db,
        options: { ...OPTIONS, dryRun: true }
      })

      expect(dry).toMatchObject({
        recordsWithLegacyEvents: 1,
        eventsWouldSequence: 1
      })
      expect(await history().findOne({ _id: 'e1' })).not.toHaveProperty(
        'sequence'
      )
    })

    test('Should support a single record and resuming after an id', async () => {
      await seedRecord('r1')
      await seedRecord('r2')
      await history().insertMany([
        event('e1', 'r1', '2026-10-01T00:00:00.000Z'),
        event('e2', 'r2', '2026-10-01T00:00:00.000Z')
      ])

      await runHistorySequenceBackfill({
        db,
        options: { ...OPTIONS, afterId: 'r1' }
      })
      expect(await history().findOne({ _id: 'e1' })).not.toHaveProperty(
        'sequence'
      )
      expect((await history().findOne({ _id: 'e2' })).sequence).toBe(1)

      const single = await runHistorySequenceBackfill({
        db,
        options: { ...OPTIONS, recordId: 'r1' }
      })
      expect(single.eventsSequenced).toBe(1)
    })

    test('Should never allocate a number a live append already holds', async () => {
      await seedRecord('r1')
      await history().insertMany([
        event('e1', 'r1', '2026-10-01T00:00:00.000Z')
      ])

      await runHistorySequenceBackfill({ db, options: OPTIONS })
      // A live append now allocates through the same counter
      const live = await records().findOneAndUpdate(
        { _id: 'r1' },
        { $inc: { historySequence: 1 } },
        { returnDocument: 'after' }
      )

      expect(live.historySequence).toBe(2)
    })
  })

  describe('runCatchEntriesRebuild', () => {
    test('Should rebuild entries from the latest snapshot, overlaying the back-filled metadata', async () => {
      await seedRecord('r1', {
        createdBySnapshot: {
          userId: OWNER,
          displayName: 'Ada',
          vesselRole: null
        },
        channel: 'app'
      })

      const report = await runCatchEntriesRebuild({
        db,
        artifactStore: artifactStore(),
        options: OPTIONS
      })
      const again = await runCatchEntriesRebuild({
        db,
        artifactStore: artifactStore(),
        options: OPTIONS
      })

      expect(report).toMatchObject({
        scanned: 1,
        recordsRebuilt: 1,
        entriesWritten: 2
      })
      expect(again).toMatchObject({ recordsRebuilt: 1, entriesWritten: 2 })
      const entries = await db
        .collection('catch-entries')
        .find({ recordId: 'r1' })
        .toArray()
      expect(entries).toHaveLength(2)
      expect(entries[0]).toMatchObject({
        channel: 'app',
        createdBy: { displayName: 'Ada' }
      })
    })

    test('Should remove entries that no longer exist in the latest snapshot', async () => {
      await seedRecord('r1')
      await db.collection('catch-entries').insertOne({
        _id: 'r1:9:9',
        recordId: 'r1'
      })

      await runCatchEntriesRebuild({
        db,
        artifactStore: artifactStore(),
        options: OPTIONS
      })

      expect(
        await db.collection('catch-entries').countDocuments({ _id: 'r1:9:9' })
      ).toBe(0)
    })

    test('Should write nothing on a dry run', async () => {
      await seedRecord('r1')

      const report = await runCatchEntriesRebuild({
        db,
        artifactStore: artifactStore(),
        options: { ...OPTIONS, dryRun: true }
      })

      expect(report).toMatchObject({ entriesWouldWrite: 2, entriesWritten: 0 })
      expect(await db.collection('catch-entries').countDocuments({})).toBe(0)
    })

    test('Should report a record without a readable snapshot and continue', async () => {
      await seedRecord('r1', { withSnapshot: false })
      await seedRecord('r2')
      await seedRecord('r3')
      store.delete(
        buildArtifactKey({
          catchRecordId: 'r3',
          submissionNumber: 1,
          type: ARTIFACT_TYPES.JSON_SNAPSHOT
        })
      )

      const report = await runCatchEntriesRebuild({
        db,
        artifactStore: artifactStore(),
        options: OPTIONS
      })

      expect(report).toMatchObject({ scanned: 3, recordsRebuilt: 1, failed: 2 })
      expect(report.failures.map((f) => f.id)).toStrictEqual(['r1', 'r3'])
    })
  })

  describe('runPreflight', () => {
    test('Should report counts and fail on a case-colliding reference or missing artifact metadata', async () => {
      await seedRecord('r1', { catchRecordReference: 'ABC-1' })
      await seedRecord('r2', {
        catchRecordReference: 'abc-1',
        withSnapshot: false
      })

      const report = await runPreflight({ db, userLookup })

      expect(report).toMatchObject({
        readOnly: true,
        result: 'Failed',
        submittedRecords: 2,
        submittedRecordsWithoutSnapshotMetadata: 1,
        alreadyBackfilledRecords: 0,
        caseCollidingReferences: { count: 1, sample: ['abc-1'] },
        unresolvedOwnerSample: { status: 'Passed', sampled: 1, unresolved: 0 },
        trigramIndexEstimate: { status: 'Blocked' }
      })
    })

    test('Should pass on clean data and mark the owner sample Blocked without a lookup', async () => {
      await seedRecord('r1')

      const report = await runPreflight({
        db,
        userLookup: { available: false, lookup: vi.fn() }
      })

      expect(report.result).toBe('Passed')
      expect(report.unresolvedOwnerSample.status).toBe('Blocked')
    })

    test('Should count owners the User Profile Service cannot resolve', async () => {
      await seedRecord('r1')
      userLookup.lookup = vi.fn(async () => ({
        names: new Map(),
        failedRequests: 0
      }))

      const report = await runPreflight({ db, userLookup })

      expect(report.unresolvedOwnerSample).toMatchObject({
        sampled: 1,
        unresolved: 1
      })
    })
  })

  describe('runReconciliation', () => {
    const reconcile = (extra = {}) =>
      runReconciliation({
        db,
        artifactStore: artifactStore(),
        batchSize: 2,
        ...extra
      })

    test('Should pass once back-fill and rebuild have run', async () => {
      await seedRecord('r1')
      await seedRecord('r2')
      await runBackfill()
      await runCatchEntriesRebuild({
        db,
        artifactStore: artifactStore(),
        options: OPTIONS
      })

      const report = await reconcile()

      expect(report.result).toBe('Passed')
      expect(report.checks.map((c) => c.result)).toStrictEqual(
        Array(5).fill('Passed')
      )
    })

    test('Should fail every check a half-finished migration leaves open', async () => {
      await seedRecord('r1')
      await records().updateOne(
        { _id: 'r1' },
        { $set: { displayStatus: 'late' } }
      )

      const report = await reconcile()

      expect(report.result).toBe('Failed')
      const failed = report.checks.filter((c) => c.result === 'Failed')
      expect(failed.map((c) => c.name)).toStrictEqual(
        expect.arrayContaining([
          expect.stringContaining('adminMetadataVersion'),
          expect.stringContaining('submissions[]'),
          expect.stringContaining('createdBySnapshot'),
          expect.stringContaining('catch-entries'),
          expect.stringContaining('persisted admin display status')
        ])
      )
    })

    test('Should mark the snapshot-reading check Not Run when skipped', async () => {
      await seedRecord('r1')
      await runBackfill()

      const report = await reconcile({ skipSnapshots: true })

      expect(report.result).toBe('Not Run')
      expect(report.checks.at(-2)).toMatchObject({ result: 'Not Run' })
    })

    test('Should fail the entry count when a snapshot cannot be read', async () => {
      await seedRecord('r1', { withSnapshot: false })
      await runBackfill()

      const report = await reconcile()

      expect(report.checks.find((c) => c.unreadableRecords)).toMatchObject({
        result: 'Failed',
        unreadableRecords: 1
      })
    })
  })
})
