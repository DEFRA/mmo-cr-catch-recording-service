import { mapVesselSnapshot } from '#/catch-recording/reference-data/snapshot-mappers.js'
import { CATCH_HISTORY_EVENT_TYPES } from '#/catch-recording/persistence/catch-history-event.js'
import { getCatchHistoryCollection } from '#/catch-recording/persistence/catch-history-collection.js'
import { getCatchRecordCollection } from '#/catch-recording/persistence/catch-record-collection.js'
import { readLatestSnapshot } from './latest-snapshot.js'
import {
  createBackfillGaps,
  planAdminMetadataBackfill
} from './admin-metadata-plan.js'
import {
  iterateRecordBatches,
  recordFailure,
  SUBMITTED_RECORD_FILTER
} from './record-batches.js'

const NOT_BACKFILLED = Object.freeze({
  ...SUBMITTED_RECORD_FILTER,
  adminMetadataVersion: Object.freeze({ $exists: false })
})
const SUBMISSION_EVENT_TYPES = Object.freeze([
  CATCH_HISTORY_EVENT_TYPES.SUBMITTED,
  CATCH_HISTORY_EVENT_TYPES.RESUBMITTED
])

function toIsoTime(value) {
  if (value instanceof Date) {
    return value.toISOString()
  }
  return typeof value === 'string' ? value : null
}

/**
 * Recorded submission times per record, from the lifecycle history (`SUBMITTED` / `RESUBMITTED` events
 * carrying `metadata.submissionNumber`). One bounded query per batch.
 *
 * @returns {Promise<Map<string, Map<number, string>>>}
 */
async function loadSubmissionTimes(db, recordIds) {
  const events = await getCatchHistoryCollection(db)
    .find(
      {
        catchRecordId: { $in: recordIds },
        eventType: { $in: SUBMISSION_EVENT_TYPES }
      },
      {
        projection: {
          catchRecordId: 1,
          timestamp: 1,
          'metadata.submissionNumber': 1
        }
      }
    )
    .sort({ timestamp: 1, _id: 1 })
    .toArray()

  const byRecord = new Map()
  for (const event of events) {
    const number = event.metadata?.submissionNumber
    const time = toIsoTime(event.timestamp)
    if (Number.isInteger(number) && time !== null) {
      const times = byRecord.get(event.catchRecordId) ?? new Map()
      if (!times.has(number)) {
        times.set(number, time)
      }
      byRecord.set(event.catchRecordId, times)
    }
  }
  return byRecord
}

/**
 * Resolves the admin-only vessel snapshot additions from Reference Data, once per vessel per run. With no
 * client (no operator token) it resolves `null` for every vessel, which the plan reports as unavailable.
 *
 * @param {{ getVesselById: (id: string) => Promise<object> }|null} referenceDataClient
 */
export function createVesselAdditionsResolver(referenceDataClient) {
  const cache = new Map()

  return async function resolveVesselAdditions(vesselId) {
    if (!referenceDataClient || typeof vesselId !== 'string') {
      return null
    }
    if (!cache.has(vesselId)) {
      try {
        const snapshot = mapVesselSnapshot(
          await referenceDataClient.getVesselById(vesselId)
        )
        cache.set(vesselId, {
          administrationSnapshot: snapshot.administrationSnapshot,
          adminPortSnapshot: snapshot.adminPortSnapshot
        })
      } catch {
        cache.set(vesselId, null)
      }
    }
    return cache.get(vesselId)
  }
}

async function readSnapshotOrNull({ artifactStore, record, gaps }) {
  try {
    const snapshot = await readLatestSnapshot({ artifactStore, record })
    if (snapshot === null) {
      gaps.snapshotUnavailable += 1
    }
    return snapshot
  } catch {
    gaps.snapshotUnavailable += 1
    return null
  }
}

async function processRecord({ context, record, submissionTimes, names }) {
  const { db, artifactStore, resolveVesselAdditions, options, report } = context
  const latestSnapshot = await readSnapshotOrNull({
    artifactStore,
    record,
    gaps: report.gaps
  })
  const { set } = planAdminMetadataBackfill({
    record,
    latestSnapshot,
    submissionTimes: submissionTimes ?? new Map(),
    displayName: names.get(record.ownerUserId) ?? null,
    vesselAdditions: await resolveVesselAdditions(record.vessel?.id),
    gaps: report.gaps
  })

  if (options.dryRun) {
    report.wouldUpdate += 1
    return
  }

  // The version guard and the absent-marker guard mean a concurrent live write wins: this update then
  // matches nothing, the record is counted as skipped, and the next run picks it up.
  const result = await getCatchRecordCollection(db).updateOne(
    {
      _id: record._id,
      version: record.version,
      adminMetadataVersion: { $exists: false }
    },
    { $set: set }
  )

  if (result.modifiedCount === 1) {
    report.updated += 1
  } else {
    report.skippedConcurrent += 1
  }
}

async function processBatch({ context, batch }) {
  const { db, userLookup, report } = context
  const submissionTimes = await loadSubmissionTimes(
    db,
    batch.map((record) => record._id)
  )
  const { names, failedRequests } = await userLookup.lookup(
    batch.map((record) => record.ownerUserId)
  )
  report.userLookupFailedRequests += failedRequests

  for (const record of batch) {
    report.scanned += 1
    try {
      await processRecord({
        context,
        record,
        submissionTimes: submissionTimes.get(record._id),
        names
      })
    } catch (error) {
      recordFailure(report, record._id, error)
    }
    report.lastId = record._id
  }
}

/**
 * Admin metadata back-fill (PRD F-2.7, Appendix C.4 step 2). Additive, idempotent, resumable
 * (`afterId`), non-destructive and dry-run capable. Never touches a stored artifact; the only write is a
 * `$set` of absent fields on the catch record.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ retrieveArtifact: Function }} input.artifactStore
 * @param {{ available: boolean, lookup: Function }} input.userLookup
 * @param {Function} input.resolveVesselAdditions
 * @param {{ dryRun: boolean, recordId?: string, afterId?: string, batchSize: number }} input.options
 * @param {(report: object) => void} [input.onBatch] progress callback (never receives a secret)
 */
export async function runAdminMetadataBackfill({
  db,
  artifactStore,
  userLookup,
  resolveVesselAdditions,
  options,
  onBatch
}) {
  const report = {
    dryRun: options.dryRun,
    userLookupAvailable: userLookup.available,
    scanned: 0,
    updated: 0,
    wouldUpdate: 0,
    skippedConcurrent: 0,
    failed: 0,
    failures: [],
    userLookupFailedRequests: 0,
    gaps: createBackfillGaps(),
    lastId: null
  }
  const context = {
    db,
    artifactStore,
    userLookup,
    resolveVesselAdditions,
    options,
    report
  }

  for await (const batch of iterateRecordBatches({
    collection: getCatchRecordCollection(db),
    filter: NOT_BACKFILLED,
    batchSize: options.batchSize,
    afterId: options.afterId,
    recordId: options.recordId
  })) {
    await processBatch({ context, batch })
    onBatch?.(report)
  }

  return report
}
