import { buildCatchEntries } from '#/catch-recording/controller/catch-entry-builder.js'
import { syncCatchEntriesForRecord } from '#/catch-recording/persistence/catch-entries-persistence.js'
import { getCatchRecordCollection } from '#/catch-recording/persistence/catch-record-collection.js'
import { readLatestSnapshot } from './latest-snapshot.js'
import {
  iterateRecordBatches,
  recordFailure,
  SUBMITTED_RECORD_FILTER
} from './record-batches.js'

export const REBUILD_RECORD_PROJECTION = Object.freeze({
  _id: 1,
  catchRecordReference: 1,
  numberOfSubmissions: 1,
  artifacts: 1,
  createdBySnapshot: 1,
  channel: 1,
  receivedAt: 1,
  lateSubmission: 1,
  amendment: 1,
  vessel: 1
})

const OVERLAID_METADATA_FIELDS = Object.freeze([
  'createdBySnapshot',
  'channel',
  'receivedAt',
  'lateSubmission',
  'amendment'
])

/**
 * A snapshot written before the admin metadata existed has none of it. The record's (back-filled) values
 * fill exactly the gaps, so the read model of a legacy record carries its creator, channel and admin port
 * while the stored artifact itself is never modified. A value the snapshot has always wins.
 */
function withRecordMetadata(snapshot, record) {
  const merged = { ...snapshot }
  for (const field of OVERLAID_METADATA_FIELDS) {
    if (merged[field] === undefined && record[field] !== undefined) {
      merged[field] = record[field]
    }
  }
  if (record.vessel) {
    merged.vessel = { ...record.vessel, ...snapshot.vessel }
  }
  return merged
}

/**
 * Builds the entries a record's latest snapshot produces. Throws when the record has no readable
 * snapshot: a record without one cannot be rebuilt and is reported as a failure, never silently skipped.
 */
export async function buildEntriesFromLatestSnapshot({
  artifactStore,
  record
}) {
  const snapshot = await readLatestSnapshot({ artifactStore, record })
  if (snapshot === null) {
    throw new Error('No JSON snapshot is recorded for the record')
  }

  return buildCatchEntries({
    recordId: record._id,
    reference: record.catchRecordReference,
    snapshot: withRecordMetadata(snapshot, record)
  })
}

async function processRecord({ db, artifactStore, record, options, report }) {
  const entries = await buildEntriesFromLatestSnapshot({
    artifactStore,
    record
  })

  if (options.dryRun) {
    report.entriesWouldWrite += entries.length
    return
  }

  await syncCatchEntriesForRecord(db, { recordId: record._id, entries })
  report.entriesWritten += entries.length
  report.recordsRebuilt += 1
}

/**
 * Catch-entries rebuild (PRD C.4 step 4, C.5). Rebuilds each submitted record's entries from its latest
 * stored snapshot via the same builder and replacement the live submission hook uses, so the result is
 * identical and safe to repeat. A record that cannot be rebuilt is reported and the run continues;
 * `--record` repairs a single record whose live refresh failed.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ retrieveArtifact: Function }} input.artifactStore
 * @param {{ dryRun: boolean, recordId?: string, afterId?: string, batchSize: number }} input.options
 * @param {(report: object) => void} [input.onBatch]
 */
export async function runCatchEntriesRebuild({
  db,
  artifactStore,
  options,
  onBatch
}) {
  const report = {
    dryRun: options.dryRun,
    scanned: 0,
    recordsRebuilt: 0,
    entriesWritten: 0,
    entriesWouldWrite: 0,
    failed: 0,
    failures: [],
    lastId: null
  }

  for await (const batch of iterateRecordBatches({
    collection: getCatchRecordCollection(db),
    filter: SUBMITTED_RECORD_FILTER,
    projection: REBUILD_RECORD_PROJECTION,
    batchSize: options.batchSize,
    afterId: options.afterId,
    recordId: options.recordId
  })) {
    for (const record of batch) {
      report.scanned += 1
      try {
        await processRecord({ db, artifactStore, record, options, report })
      } catch (error) {
        recordFailure(report, record._id, error)
      }
      report.lastId = record._id
    }
    onBatch?.(report)
  }

  return report
}
