import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { logError, logInfo } from '#/common/helpers/logging/trace-log.js'
import { canStartEdit } from '#/catch-recording/domain/lifecycle-transitions.js'
import {
  buildAmendment,
  buildCallerActor
} from '#/catch-recording/domain/record-metadata.js'
import {
  findCatchRecordByIdForOwner,
  applyEditStart
} from '#/catch-recording/persistence/catch-persistence.js'
import {
  appendCatchHistoryEvent,
  CATCH_HISTORY_EVENT_TYPES
} from '#/catch-recording/persistence/catch-history-persistence.js'
import {
  claimIdempotency,
  completeIdempotencyClaim,
  IDEMPOTENCY_CLAIM_OUTCOMES
} from '#/catch-recording/persistence/catch-idempotency-persistence.js'
import { IDEMPOTENCY_OPERATION_SCOPES } from '#/catch-recording/persistence/idempotency-operation-scope.js'
import { computeRequestFingerprint } from '#/catch-recording/persistence/idempotency-fingerprint.js'
import { buildStandardSaveResponse } from './standard-save-response.js'
import { resolveRecordAccess } from './record-access.js'

const LOG_JOURNEY = 'CATCH-AMENDMENT'
const LOG_ENTITY = 'CATCH-RECORD'
const SUCCESS = 'SUCCESS'

function trace(log, fn, message, fields) {
  log({ journey: LOG_JOURNEY, entity: LOG_ENTITY, fn, message, ...fields })
}

/**
 * Step 37: in-place amendment edit-start (`POST /v1/catch-records/{catchRecordId}/edit-start`).
 *
 * Owner-scoped, exactly like submission (amendment authorisation is ownership-gated, per
 * `docs/catch-recording-authorisation.md`'s "amendment" entry - not permission-gated like completion).
 * A staff caller holding `catch-record.admin.amend` may also reopen any submitted record (F-5.1): the amendment
 * is then attributed to that staff member and the write is guarded against the record's real owner.
 * The request payload carries one required `amendmentReason`, persisted at the record root and
 * overwritten by each new amendment.
 * Never clones the record - the same operational document returns to `DRAFT` in place, preserving its ID,
 * friendly reference, submission count, artifacts, and history.
 */

const ALLOWED_IDEMPOTENCY_FIELDS = Object.freeze([
  'expectedVersion',
  'amendmentReason'
])
const ALLOWED_IDEMPOTENCY_RESULT_FIELDS = Object.freeze(['id'])

function trustedNowIso() {
  return new Date().toISOString()
}

function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

function editStartIneligibleError() {
  return new ApplicationError({
    category: 'INVALID_LIFECYCLE_TRANSITION',
    code: 'CATCH_RECORD_EDIT_START_INELIGIBLE',
    message: 'Only a submitted or completed catch record may start an edit.'
  })
}

async function startIdempotencyClaim({
  db,
  callerUserId,
  catchRecordId,
  idempotencyKey,
  expectedVersion,
  amendmentReason
}) {
  const fingerprint = computeRequestFingerprint({
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.EDIT_START,
    idempotencyKey,
    allowedFields: ALLOWED_IDEMPOTENCY_FIELDS,
    semanticInput: { expectedVersion, amendmentReason }
  })

  const claim = await claimIdempotency(db, {
    ownerUserId: callerUserId,
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.EDIT_START,
    idempotencyKey,
    resourceId: catchRecordId,
    fingerprint
  })

  if (claim.outcome === IDEMPOTENCY_CLAIM_OUTCOMES.IN_PROGRESS) {
    throw new ApplicationError({
      category: 'IDEMPOTENCY_CONFLICT',
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      message: 'An identical request is already being processed.'
    })
  }

  return { fingerprint, claim }
}

/** Returns the record to DRAFT with the attributed amendment and appends the `EDIT_STARTED` event. */
async function applyAmendmentStart({
  db,
  authenticationContext,
  callerSnapshot,
  catchRecord,
  catchRecordId,
  ownerUserId,
  callerUserId,
  expectedVersion,
  amendmentReason
}) {
  const now = trustedNowIso()
  const actor = buildCallerActor({
    authenticationContext,
    callerSnapshot,
    vesselId: catchRecord.vessel?.id
  })

  const updated = await applyEditStart(db, {
    id: catchRecordId,
    ownerUserId,
    expectedVersion,
    amendmentReason,
    amendment: buildAmendment({
      reason: amendmentReason,
      amendedBy: actor,
      amendedAt: now
    }),
    updatedAt: now,
    updatedBy: ownerUserId
  })

  if (!updated) {
    throw catchRecordNotFoundError()
  }

  await appendCatchHistoryEvent(db, {
    catchRecordId,
    ownerUserId,
    eventType: CATCH_HISTORY_EVENT_TYPES.EDIT_STARTED,
    timestamp: now,
    actorUserId: callerUserId,
    actor,
    // The amendment that will become submission `numberOfSubmissions + 1`
    metadata: {
      amendmentNumber: catchRecord.numberOfSubmissions,
      reason: amendmentReason
    }
  })

  return updated
}

async function replayEditStart(db, claim, { catchRecordId, ownerUserId }) {
  if (claim.outcome !== IDEMPOTENCY_CLAIM_OUTCOMES.REPLAY) {
    return undefined
  }
  const existing = await findCatchRecordByIdForOwner(db, {
    id: catchRecordId,
    ownerUserId
  })
  if (!existing) {
    return undefined
  }
  trace(logInfo, 'startCatchRecordEdit', SUCCESS, {
    reference: existing.catchRecordReference ?? catchRecordId,
    data: { id: catchRecordId, replay: true }
  })
  return buildStandardSaveResponse(existing)
}

function completeEditClaim(
  db,
  callerUserId,
  catchRecordId,
  { idempotencyKey, fingerprint }
) {
  return completeIdempotencyClaim(db, {
    ownerUserId: callerUserId,
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.EDIT_START,
    idempotencyKey,
    resourceId: catchRecordId,
    fingerprint,
    result: { id: catchRecordId },
    allowedResultFields: ALLOWED_IDEMPOTENCY_RESULT_FIELDS
  })
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ userId: string }} input.authenticationContext
 * @param {string} input.catchRecordId
 * @param {number} input.expectedVersion
 * @param {string} input.amendmentReason validated at the route boundary (trimmed, 1-500 plain text)
 * @param {object} [input.callerSnapshot] trusted caller facts for the amendment attribution snapshot
 * @param {string|undefined} input.idempotencyKey optional `Idempotency-Key` header value
 * @returns {Promise<object>} The approved standard save response (Step 22), reflecting `DRAFT` with
 *   `hasUnsubmittedChanges = true`.
 */
export async function startCatchRecordEdit({
  db,
  authenticationContext,
  catchRecordId,
  expectedVersion,
  amendmentReason,
  callerSnapshot,
  idempotencyKey
}) {
  try {
    const { ownerUserId, callerUserId } = await resolveRecordAccess({
      db,
      authenticationContext,
      catchRecordId
    })

    const catchRecord = await findCatchRecordByIdForOwner(db, {
      id: catchRecordId,
      ownerUserId
    })
    if (!catchRecord) {
      throw catchRecordNotFoundError()
    }

    let idempotency
    if (idempotencyKey) {
      idempotency = await startIdempotencyClaim({
        db,
        callerUserId,
        catchRecordId,
        idempotencyKey,
        expectedVersion,
        amendmentReason
      })

      const replayed = await replayEditStart(db, idempotency.claim, {
        catchRecordId,
        ownerUserId
      })
      if (replayed) {
        return replayed
      }
    }

    if (!canStartEdit(catchRecord).valid) {
      throw editStartIneligibleError()
    }

    const updated = await applyAmendmentStart({
      db,
      authenticationContext,
      callerSnapshot,
      catchRecord,
      catchRecordId,
      ownerUserId,
      callerUserId,
      expectedVersion,
      amendmentReason
    })

    const response = buildStandardSaveResponse(updated)

    if (idempotencyKey) {
      await completeEditClaim(db, callerUserId, catchRecordId, {
        idempotencyKey,
        fingerprint: idempotency.fingerprint
      })
    }

    trace(logInfo, 'startCatchRecordEdit', SUCCESS, {
      reference: catchRecord.catchRecordReference ?? catchRecordId,
      data: { id: catchRecordId, version: response.version }
    })

    return response
  } catch (error) {
    trace(logError, 'startCatchRecordEdit', 'FAILURE', {
      reference: catchRecordId,
      error
    })
    throw error
  }
}
