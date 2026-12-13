import { appendCatchHistoryEvent } from '#/catch-recording/persistence/catch-history-persistence.js'
import { CATCH_HISTORY_COLLECTION } from '#/catch-recording/persistence/catch-history-collection.js'
import { getCatchRecordCollection } from '#/catch-recording/persistence/catch-record-collection.js'
import {
  AUDIT_OUTBOX_COLLECTION,
  AUDIT_OUTBOX_DELIVERED_RETENTION_SECONDS
} from '#/catch-recording/persistence/audit-outbox-collection.js'
import {
  configureAuditOutbox,
  enqueueAuditEvent,
  readAuditOutboxStats
} from '#/catch-recording/persistence/audit-outbox-persistence.js'
import { AUDIT_RELAY_LOCK_RESOURCE, runAuditRelayCycle } from './audit-relay.js'
import {
  recordArtifactDownloadAudit,
  recordDataExportAudit
} from './audit-staff-events.js'

const BACKOFF = { backoffBaseMs: 1000, backoffMaxMs: 8000 }
const STAFF = {
  kind: 'staff',
  id: 'staff-1',
  displayName: 'Sam',
  role: 'Admin'
}

function historyInput(overrides = {}) {
  return {
    catchRecordId: 'record-1',
    ownerUserId: 'owner-1',
    eventType: 'SUBMITTED',
    timestamp: '2026-03-01T10:00:00.000Z',
    actorUserId: 'owner-1',
    actor: { kind: 'user', id: 'owner-1', displayName: 'Ada', role: null },
    channel: 'web',
    metadata: { submissionNumber: 1 },
    ...overrides
  }
}

function fakeClient(deliver) {
  return { available: true, deliver: vi.fn(deliver) }
}

const acceptAll = (events) =>
  Promise.resolve({
    acceptedEventIds: events.map((event) => event.eventId),
    errorCode: null
  })

describe('#audit outbox (MongoDB integration)', () => {
  let server
  let db
  let logger

  const outbox = () => db.collection(AUDIT_OUTBOX_COLLECTION)

  function runCycle(client, overrides = {}) {
    return runAuditRelayCycle({
      db,
      locker: server.locker,
      client,
      logger,
      batchSize: 10,
      alertOldestPendingMinutes: 15,
      ...BACKOFF,
      ...overrides
    })
  }

  beforeAll(async () => {
    const { createServer } = await import('#/server.js')

    server = await createServer()
    await server.initialize()
    db = server.db
  })

  afterAll(async () => {
    configureAuditOutbox({ enabled: false })
    await server.stop({ timeout: 1000 })
  })

  beforeEach(async () => {
    logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn() }
    configureAuditOutbox({ enabled: true, logger })
    await getCatchRecordCollection(db).insertOne({
      _id: 'record-1',
      catchRecordReference: 'CR-2026-0001',
      ownerUserId: 'owner-1',
      createdBySnapshot: {
        userId: 'owner-1',
        displayName: 'Ada',
        vesselRole: 'Skipper'
      },
      vessel: {
        id: 'vessel-1',
        externalMarkSnapshot: 'PLN123',
        nameSnapshot: 'Sea Wolf'
      }
    })
  })

  afterEach(async () => {
    configureAuditOutbox({ enabled: false })
    await Promise.all([
      outbox().deleteMany({}),
      db.collection(CATCH_HISTORY_COLLECTION).deleteMany({}),
      getCatchRecordCollection(db).deleteMany({}),
      db.collection('mongo-locks').deleteMany({})
    ])
  })

  describe('indexes', () => {
    test('Should enforce a unique eventId and expire only delivered entries', async () => {
      const indexes = await outbox().indexes()

      expect(indexes.find((index) => index.key.eventId === 1).unique).toBe(true)
      expect(
        indexes.find((index) => index.key.deliveredAt === 1).expireAfterSeconds
      ).toBe(AUDIT_OUTBOX_DELIVERED_RETENTION_SECONDS)
      expect(indexes.some((index) => index.key.status === 1)).toBe(true)
    })
  })

  describe('lifecycle events', () => {
    test('Should write an outbox entry that matches the history entry field for field', async () => {
      const history = await appendCatchHistoryEvent(db, historyInput())

      const entries = await outbox().find({}).toArray()
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({
        eventId: history.id,
        recordId: 'record-1',
        status: 'PENDING',
        attempts: 0
      })
      expect(entries[0].payload).toMatchObject({
        eventId: history.id,
        occurredAt: history.timestamp,
        sourceService: 'catch-recording',
        recordType: 'trip',
        recordReference: { id: 'record-1', display: 'CR-2026-0001' },
        action: { code: 'TRIP_SUBMITTED' },
        actor: history.actor,
        subjectUser: {
          id: 'owner-1',
          displayName: 'Ada',
          vesselRole: 'Skipper'
        },
        vessel: { id: 'vessel-1', pln: 'PLN123', name: 'Sea Wolf' },
        details: { submissionNumber: 1, channel: 'web' }
      })
    })

    test('Should write nothing while the outbox is disabled', async () => {
      configureAuditOutbox({ enabled: false })

      await appendCatchHistoryEvent(db, historyInput())

      expect(await outbox().countDocuments()).toBe(0)
    })

    test('Should write nothing for a history event that is not audited', async () => {
      await appendCatchHistoryEvent(
        db,
        historyInput({ eventType: 'SECTION_SAVED', metadata: undefined })
      )

      expect(await outbox().countDocuments()).toBe(0)
      expect(
        await db.collection(CATCH_HISTORY_COLLECTION).countDocuments()
      ).toBe(1)
    })

    test('Should still record the history event when the outbox write fails', async () => {
      const brokenDb = {
        collection: (name) =>
          name === AUDIT_OUTBOX_COLLECTION
            ? { insertOne: () => Promise.reject(new Error('outbox down')) }
            : db.collection(name)
      }

      const history = await appendCatchHistoryEvent(brokenDb, historyInput())

      expect(history.id).toBeDefined()
      expect(
        await db.collection(CATCH_HISTORY_COLLECTION).countDocuments()
      ).toBe(1)
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'audit-outbox-enqueue-failed' }),
        'audit-outbox-enqueue-failed'
      )
    })

    test('Should treat a repeated enqueue of the same event id as a success', async () => {
      const event = { eventId: 'same', recordReference: { id: 'record-1' } }

      expect(await enqueueAuditEvent(db, event)).toBe(true)
      expect(await enqueueAuditEvent(db, event)).toBe(true)
      expect(await outbox().countDocuments()).toBe(1)
    })
  })

  describe('staff events', () => {
    test('Should enqueue an artifact download and a data export, and nothing when disabled', async () => {
      expect(
        await recordArtifactDownloadAudit({
          db,
          catchRecordId: 'record-1',
          actor: STAFF,
          submissionNumber: 1,
          artifactType: 'json'
        })
      ).toBe(true)
      expect(
        await recordDataExportAudit({
          db,
          actor: STAFF,
          exportKind: 'catch-records',
          filters: { status: 'SUBMITTED' },
          rowCount: 3,
          completed: true
        })
      ).toBe(true)

      const codes = (await outbox().find({}).toArray()).map(
        (entry) => entry.payload.action.code
      )
      expect(codes.sort()).toEqual([
        'TRIP_ARTIFACT_DOWNLOADED',
        'TRIP_DATA_EXPORTED'
      ])

      configureAuditOutbox({ enabled: false })
      expect(
        await recordDataExportAudit({
          db,
          actor: STAFF,
          exportKind: 'catch-records',
          filters: {},
          rowCount: 0,
          completed: true
        })
      ).toBe(false)
      expect(await outbox().countDocuments()).toBe(2)
    })

    test('Should not enqueue a download of a record that does not exist', async () => {
      expect(
        await recordArtifactDownloadAudit({
          db,
          catchRecordId: 'missing',
          actor: STAFF,
          submissionNumber: 1,
          artifactType: 'pdf'
        })
      ).toBe(false)
    })
  })

  describe('relay', () => {
    test('Should deliver pending events once, then do nothing on a restart or repeat cycle', async () => {
      await appendCatchHistoryEvent(db, historyInput())
      const client = fakeClient(acceptAll)

      const first = await runCycle(client)
      const second = await runCycle(client)

      expect(first).toMatchObject({ skipped: false, delivered: 1, failed: 0 })
      expect(second).toMatchObject({ delivered: 0, failed: 0 })
      expect(client.deliver).toHaveBeenCalledTimes(1)
      const [entry] = await outbox().find({}).toArray()
      expect(entry).toMatchObject({ status: 'DELIVERED' })
      expect(entry.deliveredAt).toBeInstanceOf(Date)
    })

    test('Should not fail the operation during an outage and should deliver after recovery', async () => {
      const history = await appendCatchHistoryEvent(db, historyInput())
      const down = fakeClient(() =>
        Promise.resolve({ acceptedEventIds: [], errorCode: 'NETWORK' })
      )
      const now = new Date()

      expect(await runCycle(down, { now })).toMatchObject({ failed: 1 })
      let [entry] = await outbox().find({}).toArray()
      expect(entry).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastErrorCode: 'NETWORK'
      })
      expect(entry.nextAttemptAt.getTime()).toBe(now.getTime() + 1000)

      // Not due yet: the backed-off entry is left alone
      const notDue = fakeClient(acceptAll)
      await runCycle(notDue, { now })
      expect(notDue.deliver).not.toHaveBeenCalled()

      const later = new Date(now.getTime() + 2000)
      expect(
        await runCycle(fakeClient(acceptAll), { now: later })
      ).toMatchObject({
        delivered: 1
      })
      ;[entry] = await outbox().find({ eventId: history.id }).toArray()
      expect(entry.status).toBe('DELIVERED')
    })

    test('Should double the backoff on each failure up to the cap', async () => {
      await appendCatchHistoryEvent(db, historyInput())
      const down = fakeClient(() =>
        Promise.resolve({ acceptedEventIds: [], errorCode: 'HTTP_503' })
      )
      let now = new Date()
      const delays = []

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await runCycle(down, { now })
        const [entry] = await outbox().find({}).toArray()
        delays.push(entry.nextAttemptAt.getTime() - now.getTime())
        now = entry.nextAttemptAt
      }

      expect(delays).toEqual([1000, 2000, 4000, 8000, 8000])
    })

    test('Should keep only the events the downstream did not accept', async () => {
      const first = await appendCatchHistoryEvent(db, historyInput())
      const second = await appendCatchHistoryEvent(
        db,
        historyInput({ eventType: 'DRAFT_CREATED', metadata: undefined })
      )

      const partial = fakeClient(() =>
        Promise.resolve({ acceptedEventIds: [first.id], errorCode: 'REJECTED' })
      )
      expect(await runCycle(partial)).toMatchObject({ delivered: 1, failed: 1 })

      const byId = Object.fromEntries(
        (await outbox().find({}).toArray()).map((entry) => [
          entry.eventId,
          entry
        ])
      )
      expect(byId[first.id].status).toBe('DELIVERED')
      expect(byId[second.id]).toMatchObject({ status: 'PENDING', attempts: 1 })
    })

    test('Should skip the cycle while another instance holds the relay lock', async () => {
      await appendCatchHistoryEvent(db, historyInput())
      const lock = await server.locker.lock(AUDIT_RELAY_LOCK_RESOURCE)
      const client = fakeClient(acceptAll)

      try {
        expect(await runCycle(client)).toMatchObject({ skipped: true })
        expect(client.deliver).not.toHaveBeenCalled()
      } finally {
        await lock.free()
      }
      expect(await runCycle(client)).toMatchObject({ delivered: 1 })
    })

    test('Should deliver nothing, but keep reporting, when the downstream is not configured', async () => {
      await appendCatchHistoryEvent(db, historyInput())
      const client = { available: false, deliver: vi.fn() }

      expect(await runCycle(client)).toMatchObject({ delivered: 0, failed: 0 })
      expect(client.deliver).not.toHaveBeenCalled()
      expect(await outbox().countDocuments({ status: 'PENDING' })).toBe(1)
    })

    test('Should raise the alert when the oldest pending event is over the threshold', async () => {
      await appendCatchHistoryEvent(db, historyInput())
      await outbox().updateMany(
        {},
        { $set: { createdAt: new Date(Date.now() - 20 * 60 * 1000) } }
      )
      const metrics = { counter: vi.fn() }
      const down = fakeClient(() =>
        Promise.resolve({ acceptedEventIds: [], errorCode: 'NETWORK' })
      )

      const result = await runCycle(down, {
        metrics,
        now: new Date(Date.now() + 1)
      })

      expect(result.alert).toBe(true)
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ alert: true, pendingCount: 1 }),
        'audit-outbox-oldest-pending-over-threshold'
      )
      expect(metrics.counter).toHaveBeenCalledWith('AuditDeliveryFailures', 1)
      const stats = await readAuditOutboxStats(db, new Date())
      expect(stats.oldestPendingAgeSeconds).toBeGreaterThanOrEqual(20 * 60)
    })

    test('Should send batches in creation order and drain several batches per cycle', async () => {
      for (let n = 0; n < 5; n += 1) {
        await enqueueAuditEvent(
          db,
          { eventId: `evt-${n}`, recordReference: { id: 'record-1' } },
          new Date(Date.UTC(2026, 2, 1, 10, n))
        )
      }
      const client = fakeClient(acceptAll)

      const result = await runCycle(client, { batchSize: 2 })

      expect(result.delivered).toBe(5)
      expect(
        client.deliver.mock.calls.map(([events]) =>
          events.map((event) => event.eventId)
        )
      ).toEqual([['evt-0', 'evt-1'], ['evt-2', 'evt-3'], ['evt-4']])
    })
  })
})
