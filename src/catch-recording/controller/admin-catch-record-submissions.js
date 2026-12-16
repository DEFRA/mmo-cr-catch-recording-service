import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'
import {
  ARTIFACT_TYPES,
  contentTypeForArtifactType,
  resolvePublicArtifactType
} from '#/catch-recording/artifact/artifact-keys.js'
import { retrieveCommittedArtifact } from '#/catch-recording/artifact/catch-artifact.js'
import { findSubmittedCatchRecordByReference } from '#/catch-recording/persistence/catch-admin-persistence.js'
import { toAdminActor } from '#/catch-recording/domain/history-presentation.js'
import {
  ORIGINAL_SUBMISSION_NUMBER,
  buildSubmissionLabel,
  toAmendmentView
} from './admin-catch-record-view.js'
import { buildSafeFilename } from './retrieve-submission-artifact.js'

const LOG_JOURNEY = 'ADMIN-VIEW'
const LOG_ENTITY = 'SUBMISSION-ARTIFACT'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

/**
 * The staff submission-version listing and artifact download use cases (Admin UI Support F-4.1-F-4.5).
 * Framework-neutral and owner-agnostic. Artifacts are the immutable stored objects: nothing is rendered
 * or regenerated here, and the storage key is always recomputed from trusted inputs.
 */

function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

function artifactNotAvailableError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'ARTIFACT_NOT_AVAILABLE',
    message: 'The requested submission artifact is not available.'
  })
}

function unsupportedArtifactTypeError() {
  return new ApplicationError({
    category: 'INVALID_REQUEST',
    code: 'UNSUPPORTED_ARTIFACT_TYPE',
    message: 'The requested artifact type is not supported.'
  })
}

function hasArtifact(artifacts, submissionNumber, type) {
  return artifacts.some(
    (artifact) =>
      artifact.submissionNumber === submissionNumber && artifact.type === type
  )
}

/**
 * One version of the record. `submissions[]` is the source (F-2.4); a record submitted before it existed
 * (not yet back-filled) still lists every version with the unrecoverable fields `null`.
 */
function toAdminSubmission({ number, entry, catchRecord }) {
  const artifacts = catchRecord.artifacts ?? []
  const amendment = toAmendmentView(entry?.amendment)

  return {
    number,
    label: buildSubmissionLabel(number),
    isCurrent: number === catchRecord.numberOfSubmissions,
    isOriginal: number === ORIGINAL_SUBMISSION_NUMBER,
    submittedAt: entry?.submittedAt ?? null,
    receivedAt: entry?.receivedAt ?? null,
    submittedBy: entry?.actor ? toAdminActor(entry.actor) : null,
    channel: entry?.channel ?? null,
    amendment,
    amendmentReason: amendment?.reason ?? null,
    artifacts: {
      json: hasArtifact(artifacts, number, ARTIFACT_TYPES.JSON_SNAPSHOT),
      pdf: hasArtifact(artifacts, number, ARTIFACT_TYPES.PDF_RECEIPT)
    }
  }
}

async function findSubmittedOrThrow(db, reference) {
  const catchRecord = await findSubmittedCatchRecordByReference(db, {
    reference
  })
  if (!catchRecord) {
    throw catchRecordNotFoundError()
  }
  return catchRecord
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string} input.reference
 * @returns {Promise<{ items: Array<object> }>} every submission, newest first
 * @throws {ApplicationError} `CATCH_RECORD_NOT_FOUND` for an unknown or never-submitted record
 */
export async function listAdminSubmissions({ db, reference }) {
  try {
    const catchRecord = await findSubmittedOrThrow(db, reference)
    const entries = new Map(
      (catchRecord.submissions ?? []).map((entry) => [entry.number, entry])
    )

    const items = []
    for (
      let number = catchRecord.numberOfSubmissions;
      number >= ORIGINAL_SUBMISSION_NUMBER;
      number--
    ) {
      items.push(
        toAdminSubmission({ number, entry: entries.get(number), catchRecord })
      )
    }

    logDebug({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'listAdminSubmissions',
      message: SUCCESS,
      data: { count: items.length }
    })

    return { items }
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'listAdminSubmissions',
      message: FAILURE,
      error
    })
    throw error
  }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.catchArtifactStore
 * @param {string} input.reference
 * @param {number} input.submissionNumber
 * @param {unknown} input.artifactType the public `json` or `pdf` segment
 * @returns {Promise<Readonly<{ body: Buffer, contentType: string, contentLength: number,
 *   filename: string, catchRecordId: string }>>}
 * @throws {ApplicationError} `CATCH_RECORD_NOT_FOUND`, `ARTIFACT_NOT_AVAILABLE`
 */
export async function retrieveAdminSubmissionArtifact({
  db,
  catchArtifactStore,
  reference,
  submissionNumber,
  artifactType
}) {
  try {
    const type = resolvePublicArtifactType(artifactType)
    if (!type) {
      throw unsupportedArtifactTypeError()
    }

    const catchRecord = await findSubmittedOrThrow(db, reference)
    if (
      submissionNumber > catchRecord.numberOfSubmissions ||
      !hasArtifact(catchRecord.artifacts ?? [], submissionNumber, type)
    ) {
      throw artifactNotAvailableError()
    }

    let body
    try {
      ;({ body } = await retrieveCommittedArtifact(catchArtifactStore, {
        catchRecordId: catchRecord.id,
        submissionNumber,
        type
      }))
    } catch (error) {
      // Metadata says committed but the object is gone: a missing artifact, not a server fault
      if (error?.code === 'CATCH_ARTIFACT_NOT_FOUND') {
        throw artifactNotAvailableError()
      }
      throw error
    }

    const response = Object.freeze({
      body,
      contentType: contentTypeForArtifactType(type),
      contentLength: body.length,
      filename: buildSafeFilename({
        catchRecordReference: catchRecord.catchRecordReference,
        submissionNumber,
        type
      }),
      catchRecordId: catchRecord.id
    })

    logDebug({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'retrieveAdminSubmissionArtifact',
      message: SUCCESS,
      data: { submissionNumber, type }
    })

    return response
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      reference,
      entity: LOG_ENTITY,
      fn: 'retrieveAdminSubmissionArtifact',
      message: FAILURE,
      data: { submissionNumber },
      error
    })
    throw error
  }
}
