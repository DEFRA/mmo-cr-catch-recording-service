import { getCatchEntriesCollection } from '#/catch-recording/persistence/catch-entries-collection.js'
import { getCatchRecordCollection } from '#/catch-recording/persistence/catch-record-collection.js'
import { ADMIN_METADATA_VERSION } from './admin-metadata-plan.js'
import {
  buildEntriesFromLatestSnapshot,
  REBUILD_RECORD_PROJECTION
} from './catch-entries-rebuild.js'
import {
  iterateRecordBatches,
  recordFailure,
  SUBMITTED_RECORD_FILTER
} from './record-batches.js'

const PASSED = 'Passed'
const FAILED = 'Failed'
const NOT_RUN = 'Not Run'

/** Fields that would mean an admin display status was persisted (it is always derived at read time). */
const PERSISTED_STATUS_FIELDS = Object.freeze([
  'displayStatus',
  'adminDisplayStatus',
  'adminStatus'
])

const check = (name, expected, actual) => ({
  name,
  expected,
  actual,
  result: expected === actual ? PASSED : FAILED
})

function overallResult(checks) {
  if (checks.some((entry) => entry.result === FAILED)) {
    return FAILED
  }
  return checks.some((entry) => entry.result === NOT_RUN) ? NOT_RUN : PASSED
}

async function expectedEntryCount({ db, artifactStore, batchSize }) {
  const failureReport = { failed: 0, failures: [] }
  let expected = 0

  for await (const batch of iterateRecordBatches({
    collection: getCatchRecordCollection(db),
    filter: SUBMITTED_RECORD_FILTER,
    projection: REBUILD_RECORD_PROJECTION,
    batchSize
  })) {
    for (const record of batch) {
      try {
        const entries = await buildEntriesFromLatestSnapshot({
          artifactStore,
          record
        })
        expected += entries.length
      } catch (error) {
        recordFailure(failureReport, record._id, error)
      }
    }
  }

  return { expected, unreadableRecords: failureReport.failed }
}

async function entryCountCheck({
  db,
  artifactStore,
  batchSize,
  skipSnapshots
}) {
  const name = 'catch-entries row count equals the latest-snapshot entries'
  if (skipSnapshots) {
    return { name, result: NOT_RUN, reason: 'Run with --skip-snapshots' }
  }

  const { expected, unreadableRecords } = await expectedEntryCount({
    db,
    artifactStore,
    batchSize
  })
  const actual = await getCatchEntriesCollection(db).countDocuments({})
  const compared = check(name, expected, actual)

  // A record whose snapshot cannot be read makes the expected total unreliable
  return unreadableRecords > 0
    ? { ...compared, result: FAILED, unreadableRecords }
    : compared
}

/**
 * Migration reconciliation (PRD Appendix C.4). Read-only; reports each check with its expected and actual
 * value and a single `Passed` / `Failed` / `Not Run` result. The result is meant to be stored with the
 * release evidence; a failed run is simply repaired by re-running the relevant script.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ retrieveArtifact: Function }} input.artifactStore
 * @param {number} input.batchSize
 * @param {boolean} [input.skipSnapshots] skip the snapshot-reading entry-count check
 */
export async function runReconciliation({
  db,
  artifactStore,
  batchSize,
  skipSnapshots = false
}) {
  const records = getCatchRecordCollection(db)
  const submitted = SUBMITTED_RECORD_FILTER

  const [
    submittedCount,
    backfilledCount,
    wrongSubmissionCount,
    wrongCreatorCount,
    persistedStatusCount
  ] = await Promise.all([
    records.countDocuments(submitted),
    records.countDocuments({
      ...submitted,
      adminMetadataVersion: ADMIN_METADATA_VERSION
    }),
    records.countDocuments({
      ...submitted,
      $expr: {
        $ne: [
          { $size: { $ifNull: ['$submissions', []] } },
          '$numberOfSubmissions'
        ]
      }
    }),
    records.countDocuments({
      ...submitted,
      $expr: { $ne: ['$createdBySnapshot.userId', '$ownerUserId'] }
    }),
    records.countDocuments({
      $or: PERSISTED_STATUS_FIELDS.map((field) => ({
        [field]: { $exists: true }
      }))
    })
  ])

  const checks = [
    check(
      'submitted records equal records with adminMetadataVersion = 1',
      submittedCount,
      backfilledCount
    ),
    check(
      'submitted records whose submissions[] length differs from numberOfSubmissions',
      0,
      wrongSubmissionCount
    ),
    check(
      'submitted records whose createdBySnapshot.userId differs from ownerUserId',
      0,
      wrongCreatorCount
    ),
    await entryCountCheck({ db, artifactStore, batchSize, skipSnapshots }),
    check(
      'records with a persisted admin display status field',
      0,
      persistedStatusCount
    )
  ]

  return { readOnly: true, checks, result: overallResult(checks) }
}
