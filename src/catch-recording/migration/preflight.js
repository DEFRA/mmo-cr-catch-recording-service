import { getCatchRecordCollection } from '#/catch-recording/persistence/catch-record-collection.js'
import { ARTIFACT_TYPES } from '#/catch-recording/artifact/artifact-keys.js'
import { SUBMITTED_RECORD_FILTER } from './record-batches.js'

const COLLISION_SAMPLE_LIMIT = 50
const OWNER_SAMPLE_SIZE = 100
const BLOCKED = 'Blocked'

async function findCaseCollisions(collection) {
  const groups = await collection
    .aggregate(
      [
        {
          $group: {
            _id: { $toLower: '$catchRecordReference' },
            count: { $sum: 1 }
          }
        },
        { $match: { count: { $gt: 1 } } },
        { $limit: COLLISION_SAMPLE_LIMIT + 1 }
      ],
      { allowDiskUse: true }
    )
    .toArray()

  return {
    count: Math.min(groups.length, COLLISION_SAMPLE_LIMIT),
    truncated: groups.length > COLLISION_SAMPLE_LIMIT,
    // Lower-cased references only; they are business identifiers, not personal data
    sample: groups.slice(0, COLLISION_SAMPLE_LIMIT).map((group) => group._id)
  }
}

async function sampleUnresolvedOwners({ collection, userLookup }) {
  if (!userLookup.available) {
    return {
      status: BLOCKED,
      reason: 'No User Profile Service lookup is configured'
    }
  }

  const owners = await collection
    .aggregate([
      { $match: SUBMITTED_RECORD_FILTER },
      { $sample: { size: OWNER_SAMPLE_SIZE } },
      { $project: { ownerUserId: 1 } }
    ])
    .toArray()
  const ids = [...new Set(owners.map((owner) => owner.ownerUserId))]
  const { names, failedRequests } = await userLookup.lookup(ids)

  return {
    status: failedRequests > 0 ? 'Failed' : 'Passed',
    sampled: ids.length,
    unresolved: ids.filter((id) => !names.has(id)).length,
    failedRequests
  }
}

/**
 * Read-only pre-checks before the admin schema changes (PRD Appendix C.6). Writes nothing. Reports counts
 * only - no personal data and no secret.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ available: boolean, lookup: Function }} input.userLookup
 */
export async function runPreflight({ db, userLookup }) {
  const collection = getCatchRecordCollection(db)

  const [
    caseCollisions,
    submitted,
    missingArtifactMetadata,
    alreadyBackfilled,
    ownerSample
  ] = await Promise.all([
    findCaseCollisions(collection),
    collection.countDocuments(SUBMITTED_RECORD_FILTER),
    collection.countDocuments({
      ...SUBMITTED_RECORD_FILTER,
      artifacts: {
        $not: { $elemMatch: { type: ARTIFACT_TYPES.JSON_SNAPSHOT } }
      }
    }),
    collection.countDocuments({
      ...SUBMITTED_RECORD_FILTER,
      adminMetadataVersion: { $exists: true }
    }),
    sampleUnresolvedOwners({ collection, userLookup })
  ])

  const ready = caseCollisions.count === 0 && missingArtifactMetadata === 0

  return {
    readOnly: true,
    caseCollidingReferences: caseCollisions,
    submittedRecords: submitted,
    submittedRecordsWithoutSnapshotMetadata: missingArtifactMetadata,
    alreadyBackfilledRecords: alreadyBackfilled,
    unresolvedOwnerSample: ownerSample,
    trigramIndexEstimate: {
      status: BLOCKED,
      reason:
        'Needs a production-sized copy of the data; run the C.6 step 4 estimate in a test environment'
    },
    result: ready ? 'Passed' : 'Failed'
  }
}
