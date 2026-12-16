import { getCatchRecordCollection } from './catch-record-collection.js'
import { toCanonicalRecord } from './catch-record-mapper.js'
import { assertPlainString } from './persistence-guards.js'
import {
  unexpectedPersistenceError,
  malformedDocumentError,
  versionConflictError,
  ineligibleSubmissionError,
  ineligibleCompletionError,
  ineligibleEditStartError
} from './catch-persistence-errors.js'
import { validateExpectedVersion } from './expected-version.js'
import { PERSISTED_STATUSES } from '../domain/lifecycle-status.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'

/**
 * `CatchPersistence`'s Step 34/36/37 lifecycle-commitment primitives (`applySubmission`,
 * `applyCompletion`, `applyEditStart`). Split out of `catch-persistence.js` (re-exported from there
 * unchanged, so every existing import site is unaffected) purely to keep that file's own length within
 * the approved bound — this remains the same `CatchPersistence` module boundary: every operation here
 * still guards its scalar inputs with `persistence-guards.js`/`expected-version.js` before building any
 * MongoDB filter or update document, maps explicitly via `catch-record-mapper.js`, and translates every
 * MongoDB failure via `catch-persistence-errors.js` — no raw MongoDB error, filter, update document, or
 * document content ever reaches a caller. See `docs/catch-recording-persistence.md` for the full
 * contract.
 */

function mapStoredDocument(document) {
  try {
    return toCanonicalRecord(document)
  } catch (cause) {
    throw malformedDocumentError(cause)
  }
}

/**
 * Rejects an `artifacts` value unless it is an array of plain objects, each carrying at least the
 * approved `{ submissionNumber, type }` identity fields - the one shape `CatchArtifact`/`PDFGenerator`
 * (Step 33) ever produces. Never inspects deeper than this identity (content type/length/checksum are
 * additional safe fields a caller may include, never required by this guard).
 *
 * @param {unknown} artifacts
 */
function assertArtifactsArray(artifacts) {
  if (!Array.isArray(artifacts)) {
    throw new TypeError('"artifacts" must be an array')
  }

  for (const artifact of artifacts) {
    if (
      artifact === null ||
      typeof artifact !== 'object' ||
      Array.isArray(artifact) ||
      !Number.isInteger(artifact.submissionNumber) ||
      typeof artifact.type !== 'string' ||
      artifact.type.length === 0
    ) {
      throw new TypeError(
        '"artifacts" entries must each carry an integer "submissionNumber" and a non-empty "type"'
      )
    }
  }
}

function assertPlainObject(value, name) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`"${name}" must be a plain object`)
  }
}

/**
 * The optional Admin UI Support metadata committed atomically with a submission. `retainedCatch` and the
 * `submissions[]` entry are written for every submission; `firstSubmission` (`lateSubmission` and
 * `receivedAt`) only for the first, so those two are never recomputed or overwritten afterwards.
 */
function buildSubmissionMetadataUpdate({
  retainedCatch,
  adminSearch,
  firstSubmission,
  submissionEntry
}) {
  const set = {}
  if (adminSearch !== undefined) {
    assertPlainObject(adminSearch, 'adminSearch')
    Object.assign(set, adminSearch)
  }
  if (retainedCatch !== undefined) {
    set.retainedCatch = retainedCatch
  }
  if (firstSubmission !== undefined) {
    assertPlainObject(firstSubmission, 'firstSubmission')
    set.lateSubmission = firstSubmission.lateSubmission
    set.receivedAt = firstSubmission.receivedAt
  }

  if (submissionEntry !== undefined) {
    assertPlainObject(submissionEntry, 'submissionEntry')
  }

  return {
    set,
    ...(submissionEntry === undefined
      ? {}
      : { push: { submissions: submissionEntry } })
  }
}

function assertSafeSubmissionNumber(submissionNumber) {
  if (!Number.isInteger(submissionNumber) || submissionNumber <= 0) {
    throw new TypeError('"submissionNumber" must be a positive integer')
  }
}

/**
 * Step 34/38's one atomic submission-commitment primitive, reused identically by first submission and
 * resubmission (the persisted source status is `DRAFT` in both cases - a never-submitted draft for the
 * former, an amended draft for the latter; eligibility between the two is decided by the caller before
 * this primitive is ever called). Extends the exact same atomic predicate/update shape as
 * `applyCompleteReplacement` (status embedded in the predicate alongside id/owner/version), so a
 * concurrent lifecycle change or a stale version both fail the single atomic call rather than racing an
 * application-level check.
 *
 * On success: `status` becomes `SUBMITTED`, `numberOfSubmissions` becomes the caller-supplied
 * deterministic `submissionNumber`, `hasUnsubmittedChanges` is cleared, the complete `artifacts` array
 * (prior entries preserved, new entries appended by the caller before calling this primitive) is set,
 * submission metadata is recorded, and `version` increments by exactly `1`.
 *
 * @param {import('mongodb').Db} db
 * @param {{
 *   id: string,
 *   ownerUserId: string,
 *   expectedVersion: number,
 *   submissionNumber: number,
 *   artifacts: ReadonlyArray<{ submissionNumber: number, type: string }>,
 *   submittedAt: string,
 *   submittedBy: string,
 *   updatedAt: string,
 *   updatedBy: string,
 *   retainedCatch?: boolean,
 *   adminSearch?: object,
 *   firstSubmission?: { lateSubmission: boolean, receivedAt: string },
 *   submissionEntry?: object
 * }} params the last four are the optional Admin UI Support metadata, committed in the same atomic
 *   update (`$push` of the `submissions[]` entry; never a second write)
 * @returns {Promise<import('../domain/canonical-catch-record.js').CatchRecord|null>} The updated
 *   canonical record, or `null` when the record does not exist for this owner.
 * @throws {import('#/common/helpers/errors/application-error.js').ApplicationError}
 *   `INVALID_LIFECYCLE_TRANSITION` or `VERSION_CONFLICT`.
 */
export async function applySubmission(
  db,
  {
    id,
    ownerUserId,
    expectedVersion,
    submissionNumber,
    artifacts,
    submittedAt,
    submittedBy,
    updatedAt,
    updatedBy,
    retainedCatch,
    adminSearch,
    firstSubmission,
    submissionEntry
  }
) {
  assertPlainString(id, 'id')
  assertPlainString(ownerUserId, 'ownerUserId')
  const matchedVersion = validateExpectedVersion(expectedVersion)
  assertSafeSubmissionNumber(submissionNumber)
  assertArtifactsArray(artifacts)
  assertPlainString(submittedAt, 'submittedAt')
  assertPlainString(submittedBy, 'submittedBy')
  assertPlainString(updatedAt, 'updatedAt')
  assertPlainString(updatedBy, 'updatedBy')
  const metadata = buildSubmissionMetadataUpdate({
    retainedCatch,
    adminSearch,
    firstSubmission,
    submissionEntry
  })

  const collection = getCatchRecordCollection(db)

  let document
  try {
    document = await collection.findOneAndUpdate(
      {
        _id: id,
        ownerUserId,
        status: PERSISTED_STATUSES.DRAFT,
        version: matchedVersion
      },
      {
        $set: {
          status: PERSISTED_STATUSES.SUBMITTED,
          numberOfSubmissions: submissionNumber,
          hasUnsubmittedChanges: false,
          artifacts,
          submittedAt,
          submittedBy,
          updatedAt,
          updatedBy,
          ...metadata.set
        },
        ...(metadata.push ? { $push: metadata.push } : {}),
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    )
  } catch (error) {
    logError({
      journey: 'PERSISTENCE',
      reference: id,
      entity: 'CATCH-RECORD',
      fn: 'applySubmission',
      message: 'FAILURE',
      data: { expectedVersion: matchedVersion, submissionNumber },
      error
    })
    throw unexpectedPersistenceError(error)
  }

  if (document) {
    const record = mapStoredDocument(document)
    logDebug({
      journey: 'PERSISTENCE',
      reference: record.catchRecordReference ?? id,
      entity: 'CATCH-RECORD',
      fn: 'applySubmission',
      message: 'SUCCESS',
      data: { version: record.version, submissionNumber }
    })
    return record
  }

  const missed = await classifySubmissionMiss(collection, { id, ownerUserId })
  logDebug({
    journey: 'PERSISTENCE',
    reference: id,
    entity: 'CATCH-RECORD',
    fn: 'applySubmission',
    message: 'NOT-FOUND',
    data: { found: false }
  })
  return missed
}

/**
 * Classifies why the atomic submission-commitment update above found no match. Runs only after the
 * write has already failed to match - this diagnostic read never gates, retries, or otherwise controls
 * the write.
 *
 * @param {import('mongodb').Collection} collection
 * @param {{ id: string, ownerUserId: string }} params
 * @returns {Promise<null>}
 * @throws {import('#/common/helpers/errors/application-error.js').ApplicationError}
 */
async function classifySubmissionMiss(collection, { id, ownerUserId }) {
  let existing
  try {
    existing = await collection.findOne({ _id: id, ownerUserId })
  } catch (error) {
    throw unexpectedPersistenceError(error)
  }

  if (existing === null) {
    return null
  }

  if (existing.status !== PERSISTED_STATUSES.DRAFT) {
    const error = ineligibleSubmissionError()
    logError({
      journey: 'PERSISTENCE',
      reference: id,
      entity: 'CATCH-RECORD',
      fn: 'classifySubmissionMiss',
      message: 'FAILURE',
      error
    })
    throw error
  }

  const conflict = versionConflictError()
  logError({
    journey: 'PERSISTENCE',
    reference: id,
    entity: 'CATCH-RECORD',
    fn: 'classifySubmissionMiss',
    message: 'FAILURE',
    error: conflict
  })
  throw conflict
}

/**
 * Step 36's one atomic restricted-completion primitive. Deliberately **not** owner-scoped - the
 * predicate matches only canonical identity (`_id`), persisted status (`SUBMITTED`), and the caller's
 * expected version, exactly mirroring every other atomic primitive's "predicate, not an application
 * read, controls the write" guarantee, applied to a permission-gated (not ownership-gated) operation.
 * The completion endpoint has been removed as deprecated and this primitive currently has no caller; it
 * enforces only the lifecycle and concurrency preconditions, so any future caller must authorise first.
 *
 * On success: `status` becomes `COMPLETE`, trusted completion metadata is recorded, and `version`
 * increments by exactly `1`. Submission count and artifacts are untouched (not part of this `$set`).
 *
 * @param {import('mongodb').Db} db
 * @param {{ id: string, expectedVersion: number, completedAt: string, completedBy: string }} params
 * @returns {Promise<import('../domain/canonical-catch-record.js').CatchRecord|null>} The updated
 *   canonical record, or `null` when no record exists with this id.
 * @throws {import('#/common/helpers/errors/application-error.js').ApplicationError}
 *   `INVALID_LIFECYCLE_TRANSITION` or `VERSION_CONFLICT`.
 */
export async function applyCompletion(
  db,
  { id, expectedVersion, completedAt, completedBy }
) {
  assertPlainString(id, 'id')
  const matchedVersion = validateExpectedVersion(expectedVersion)
  assertPlainString(completedAt, 'completedAt')
  assertPlainString(completedBy, 'completedBy')

  const collection = getCatchRecordCollection(db)

  let document
  try {
    document = await collection.findOneAndUpdate(
      {
        _id: id,
        status: PERSISTED_STATUSES.SUBMITTED,
        version: matchedVersion
      },
      {
        $set: {
          status: PERSISTED_STATUSES.COMPLETE,
          completedAt,
          completedBy,
          updatedAt: completedAt,
          updatedBy: completedBy
        },
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    )
  } catch (error) {
    logError({
      journey: 'PERSISTENCE',
      reference: id,
      entity: 'CATCH-RECORD',
      fn: 'applyCompletion',
      message: 'FAILURE',
      data: { expectedVersion: matchedVersion },
      error
    })
    throw unexpectedPersistenceError(error)
  }

  if (document) {
    const record = mapStoredDocument(document)
    logDebug({
      journey: 'PERSISTENCE',
      reference: record.catchRecordReference ?? id,
      entity: 'CATCH-RECORD',
      fn: 'applyCompletion',
      message: 'SUCCESS',
      data: { version: record.version }
    })
    return record
  }

  const missed = await classifyCompletionMiss(collection, { id })
  logDebug({
    journey: 'PERSISTENCE',
    reference: id,
    entity: 'CATCH-RECORD',
    fn: 'applyCompletion',
    message: 'NOT-FOUND',
    data: { found: false }
  })
  return missed
}

/**
 * Classifies why the atomic completion update above found no match. Runs only after the write has
 * already failed to match - this diagnostic read never gates, retries, or otherwise controls the write.
 * Not owner-scoped, matching `applyCompletion`'s own predicate.
 *
 * @param {import('mongodb').Collection} collection
 * @param {{ id: string }} params
 * @returns {Promise<null>}
 * @throws {import('#/common/helpers/errors/application-error.js').ApplicationError}
 */
async function classifyCompletionMiss(collection, { id }) {
  let existing
  try {
    existing = await collection.findOne({ _id: id })
  } catch (error) {
    throw unexpectedPersistenceError(error)
  }

  if (existing === null) {
    return null
  }

  if (existing.status !== PERSISTED_STATUSES.SUBMITTED) {
    const error = ineligibleCompletionError()
    logError({
      journey: 'PERSISTENCE',
      reference: id,
      entity: 'CATCH-RECORD',
      fn: 'classifyCompletionMiss',
      message: 'FAILURE',
      error
    })
    throw error
  }

  const conflict = versionConflictError()
  logError({
    journey: 'PERSISTENCE',
    reference: id,
    entity: 'CATCH-RECORD',
    fn: 'classifyCompletionMiss',
    message: 'FAILURE',
    error: conflict
  })
  throw conflict
}

/** The two persisted statuses eligible for edit-start - a submitted or completed record may return to
 * `DRAFT`; an already-`DRAFT` record (amended or not) may not. */
const EDIT_START_ELIGIBLE_STATUSES = Object.freeze([
  PERSISTED_STATUSES.SUBMITTED,
  PERSISTED_STATUSES.COMPLETE
])

/**
 * Step 37's one atomic edit-start primitive. Extends the exact same atomic predicate/update shape as
 * `applyCompleteReplacement`/`applySubmission` (status embedded in the predicate alongside
 * id/owner/version), restricted here to the two eligible source statuses via `$in` - a trusted,
 * hard-coded constant array, never built from caller input. Preserves everything else by never
 * `$set`-ing it: `numberOfSubmissions`, `artifacts`, `submittedAt`/`submittedBy`, and
 * `completedAt`/`completedBy` all survive unchanged - this primitive never clones the record and never
 * persists `DRAFT_EDIT`/`AMENDED`.
 *
 * @param {import('mongodb').Db} db
 * @param {{ id: string, ownerUserId: string, expectedVersion: number, amendmentReason: string,
 *   amendment?: object, updatedAt: string, updatedBy: string }} params `amendmentReason` is persisted at
 *   the record root; the optional `amendment` object (Admin UI Support F-2.4) is persisted with it in the
 *   same atomic update.
 * @returns {Promise<import('../domain/canonical-catch-record.js').CatchRecord|null>} The updated
 *   canonical record, or `null` when the record does not exist for this owner.
 * @throws {import('#/common/helpers/errors/application-error.js').ApplicationError}
 *   `INVALID_LIFECYCLE_TRANSITION` or `VERSION_CONFLICT`.
 */
export async function applyEditStart(
  db,
  {
    id,
    ownerUserId,
    expectedVersion,
    amendmentReason,
    amendment,
    updatedAt,
    updatedBy
  }
) {
  assertPlainString(id, 'id')
  assertPlainString(ownerUserId, 'ownerUserId')
  const matchedVersion = validateExpectedVersion(expectedVersion)
  assertPlainString(amendmentReason, 'amendmentReason')
  if (amendment !== undefined) {
    assertPlainObject(amendment, 'amendment')
  }
  assertPlainString(updatedAt, 'updatedAt')
  assertPlainString(updatedBy, 'updatedBy')

  const collection = getCatchRecordCollection(db)

  let document
  try {
    document = await collection.findOneAndUpdate(
      {
        _id: id,
        ownerUserId,
        status: { $in: EDIT_START_ELIGIBLE_STATUSES },
        version: matchedVersion
      },
      {
        $set: {
          status: PERSISTED_STATUSES.DRAFT,
          hasUnsubmittedChanges: true,
          amendmentReason,
          ...(amendment === undefined ? {} : { amendment }),
          updatedAt,
          updatedBy
        },
        $inc: { version: 1 }
      },
      { returnDocument: 'after' }
    )
  } catch (error) {
    logError({
      journey: 'PERSISTENCE',
      reference: id,
      entity: 'CATCH-RECORD',
      fn: 'applyEditStart',
      message: 'FAILURE',
      data: { expectedVersion: matchedVersion },
      error
    })
    throw unexpectedPersistenceError(error)
  }

  if (document) {
    const record = mapStoredDocument(document)
    logDebug({
      journey: 'PERSISTENCE',
      reference: record.catchRecordReference ?? id,
      entity: 'CATCH-RECORD',
      fn: 'applyEditStart',
      message: 'SUCCESS',
      data: { version: record.version }
    })
    return record
  }

  const missed = await classifyEditStartMiss(collection, { id, ownerUserId })
  logDebug({
    journey: 'PERSISTENCE',
    reference: id,
    entity: 'CATCH-RECORD',
    fn: 'applyEditStart',
    message: 'NOT-FOUND',
    data: { found: false }
  })
  return missed
}

/**
 * Classifies why the atomic edit-start update above found no match. Runs only after the write has
 * already failed to match - this diagnostic read never gates, retries, or otherwise controls the write.
 *
 * @param {import('mongodb').Collection} collection
 * @param {{ id: string, ownerUserId: string }} params
 * @returns {Promise<null>}
 * @throws {import('#/common/helpers/errors/application-error.js').ApplicationError}
 */
async function classifyEditStartMiss(collection, { id, ownerUserId }) {
  let existing
  try {
    existing = await collection.findOne({ _id: id, ownerUserId })
  } catch (error) {
    throw unexpectedPersistenceError(error)
  }

  if (existing === null) {
    return null
  }

  if (!EDIT_START_ELIGIBLE_STATUSES.includes(existing.status)) {
    const error = ineligibleEditStartError()
    logError({
      journey: 'PERSISTENCE',
      reference: id,
      entity: 'CATCH-RECORD',
      fn: 'classifyEditStartMiss',
      message: 'FAILURE',
      error
    })
    throw error
  }

  const conflict = versionConflictError()
  logError({
    journey: 'PERSISTENCE',
    reference: id,
    entity: 'CATCH-RECORD',
    fn: 'classifyEditStartMiss',
    message: 'FAILURE',
    error: conflict
  })
  throw conflict
}
