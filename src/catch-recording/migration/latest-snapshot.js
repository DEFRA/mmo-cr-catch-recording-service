import {
  ARTIFACT_TYPES,
  buildArtifactKey
} from '#/catch-recording/artifact/artifact-keys.js'

/**
 * The highest-numbered JSON snapshot entry in a record's artifact metadata, or `null`.
 *
 * @param {{ artifacts?: Array<{ type: string, submissionNumber: number }> }} record
 */
export function findLatestSnapshotMetadata(record) {
  let latest = null
  for (const artifact of record.artifacts ?? []) {
    if (
      artifact?.type === ARTIFACT_TYPES.JSON_SNAPSHOT &&
      Number.isInteger(artifact.submissionNumber) &&
      (latest === null || artifact.submissionNumber > latest.submissionNumber)
    ) {
      latest = artifact
    }
  }
  return latest
}

/**
 * Reads and parses the latest stored JSON snapshot of a record through the artifact store. The stored
 * artifact is only ever read, never rewritten.
 *
 * @param {Object} input
 * @param {{ retrieveArtifact: (key: string) => Promise<{ body: Buffer }> }} input.artifactStore
 * @param {{ _id: string, artifacts?: unknown[] }} input.record
 * @returns {Promise<object|null>} `null` when the record has no JSON snapshot metadata
 * @throws when retrieval or parsing fails (the caller decides how to classify it)
 */
export async function readLatestSnapshot({ artifactStore, record }) {
  const latest = findLatestSnapshotMetadata(record)
  if (latest === null) {
    return null
  }

  const { body } = await artifactStore.retrieveArtifact(
    buildArtifactKey({
      catchRecordId: record._id,
      submissionNumber: latest.submissionNumber,
      type: ARTIFACT_TYPES.JSON_SNAPSHOT
    })
  )

  return JSON.parse(Buffer.from(body).toString('utf8'))
}
