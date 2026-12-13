import { getCatchHistoryCollection } from '#/catch-recording/persistence/catch-history-collection.js'
import { getCatchRecordCollection } from '#/catch-recording/persistence/catch-record-collection.js'
import { iterateRecordBatches, recordFailure } from './record-batches.js'

const UNSEQUENCED = Object.freeze({
  sequence: Object.freeze({ $exists: false })
})

/**
 * Reserves a block of `count` sequence numbers for a record with one atomic `$inc` of its
 * `historySequence` counter - the same counter live appends use - so a concurrent live append can never
 * receive a number from the reserved block. Returns the first number of the block, or `null` when the
 * record no longer exists.
 */
async function reserveSequenceBlock(db, recordId, count) {
  const record = await getCatchRecordCollection(db).findOneAndUpdate(
    { _id: recordId },
    { $inc: { historySequence: count } },
    { returnDocument: 'after', projection: { historySequence: 1 } }
  )

  return Number.isInteger(record?.historySequence)
    ? record.historySequence - count + 1
    : null
}

async function assignSequences({ db, recordId, events, report }) {
  const first = await reserveSequenceBlock(db, recordId, events.length)
  if (first === null) {
    report.orphanedEvents += events.length
    return
  }

  const history = getCatchHistoryCollection(db)
  const result = await history.bulkWrite(
    events.map((event, index) => ({
      updateOne: {
        // Never overwrite a sequence that is already present
        filter: { _id: event._id, ...UNSEQUENCED },
        update: { $set: { sequence: first + index } }
      }
    })),
    { ordered: true }
  )

  report.eventsSequenced += result.modifiedCount
  report.eventsSkipped += events.length - result.modifiedCount
}

async function processRecord({ db, recordId, options, report }) {
  const events = await getCatchHistoryCollection(db)
    .find(
      { catchRecordId: recordId, ...UNSEQUENCED },
      { projection: { _id: 1 } }
    )
    .sort({ timestamp: 1, _id: 1 })
    .toArray()

  if (events.length === 0) {
    return
  }

  report.recordsWithLegacyEvents += 1
  if (options.dryRun) {
    report.eventsWouldSequence += events.length
    return
  }

  await assignSequences({ db, recordId, events, report })
}

/**
 * Lifecycle-history sequence back-fill (PRD C.4 step 3). For each record, assigns `sequence` to legacy
 * events (those without one) in `timestamp, _id` order from a block reserved on the record's
 * `historySequence` counter. Events that already have a sequence are never touched, so it is safe to
 * repeat, to interrupt, and to run alongside live appends; a failure after a reservation leaves a gap,
 * never a duplicate. Event types, timestamps and metadata are never changed.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ dryRun: boolean, recordId?: string, afterId?: string, batchSize: number }} input.options
 * @param {(report: object) => void} [input.onBatch]
 */
export async function runHistorySequenceBackfill({ db, options, onBatch }) {
  const report = {
    dryRun: options.dryRun,
    scanned: 0,
    recordsWithLegacyEvents: 0,
    eventsSequenced: 0,
    eventsWouldSequence: 0,
    eventsSkipped: 0,
    orphanedEvents: 0,
    failed: 0,
    failures: [],
    lastId: null
  }

  for await (const batch of iterateRecordBatches({
    collection: getCatchRecordCollection(db),
    projection: { _id: 1 },
    batchSize: options.batchSize,
    afterId: options.afterId,
    recordId: options.recordId
  })) {
    for (const { _id: recordId } of batch) {
      report.scanned += 1
      try {
        await processRecord({ db, recordId, options, report })
      } catch (error) {
        recordFailure(report, recordId, error)
      }
      report.lastId = recordId
    }
    onBatch?.(report)
  }

  return report
}
