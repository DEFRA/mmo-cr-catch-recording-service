import { randomUUID } from 'node:crypto'

import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { logError, logInfo } from '#/common/helpers/logging/trace-log.js'
import {
  CANONICAL_SCHEMA_VERSION,
  NEW_DRAFT_DEFAULTS
} from '#/catch-recording/domain/canonical-catch-record.js'
import { PERSISTED_STATUSES } from '#/catch-recording/domain/lifecycle-status.js'
import {
  generateCatchRecordReference,
  isValidCatchRecordReferenceFormat
} from '#/catch-recording/domain/catch-record-reference.js'
import { resolveRecordChannel } from '#/catch-recording/domain/channel-policy.js'
import {
  buildCallerActor,
  buildCreatedBySnapshot,
  deriveVesselRole
} from '#/catch-recording/domain/record-metadata.js'
import { resolveVessel } from '#/catch-recording/reference-data/vessel-resolution.js'
import {
  createCatchRecord,
  findCatchRecordByIdForOwner,
  findCatchRecordByReference,
  MIN_EXPECTED_VERSION
} from '#/catch-recording/persistence/catch-persistence.js'
import { duplicateCatchRecordReferenceError } from '#/catch-recording/persistence/catch-persistence-errors.js'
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

const LOG_JOURNEY = 'DRAFT-CREATION'
const LOG_ENTITY = 'CATCH-RECORD'
const SUCCESS = 'SUCCESS'

function trace(log, fn, message, fields) {
  log({ journey: LOG_JOURNEY, entity: LOG_ENTITY, fn, message, ...fields })
}

/**
 * Step 18: first persistent draft Catch Record creation (`POST /v1/catch-records`).
 *
 * Orchestrates, in the approved order: vessel authorisation and resolution (Step 14/15/16, reusing
 * `resolveVessel`), friendly-reference generation (Step 17), canonical initial-draft construction with
 * trusted server-owned metadata, targeted idempotency (Step 12, `DRAFT_CREATION` scope - optional, only
 * applied when the caller supplies an `Idempotency-Key`), persistence (Step 09), and initial history
 * (Step 10). Never trusts a client-supplied owner, audit, status, or version value.
 *
 * Step 43 adds one further, narrowly-scoped exception to "never trusts a client-supplied ... reference
 * value": the caller may optionally supply `catchRecordReference` on this one creation request. When
 * supplied it is validated against the exact same approved format the generator itself produces
 * (`CATCH_RECORD_REFERENCE_PATTERN`) and checked for uniqueness before being persisted as-is; when
 * omitted, behaviour is unchanged - the service generates it (Step 17). Once persisted, the field reverts
 * to being fully server-owned and immutable (`SERVER_OWNED_FIELDS` already blocks it from every other
 * endpoint).
 */

const DRAFT_CREATION_ALLOWED_FIELDS = Object.freeze([
  'vesselId',
  'catchRecordReference',
  'channel'
])
const DRAFT_CREATION_ALLOWED_RESULT_FIELDS = Object.freeze([
  'id',
  'catchRecordReference'
])

function trustedNowIso() {
  return new Date().toISOString()
}

function requireVesselId(vesselId) {
  if (typeof vesselId !== 'string' || vesselId.trim().length === 0) {
    throw new ApplicationError({
      category: 'INVALID_REQUEST',
      code: 'VESSEL_ID_REQUIRED',
      message: 'A vessel id is required.'
    })
  }
}

function validateSuppliedCatchRecordReferenceFormat(catchRecordReference) {
  if (!isValidCatchRecordReferenceFormat(catchRecordReference)) {
    throw new ApplicationError({
      category: 'INVALID_REQUEST',
      code: 'CATCH_RECORD_REFERENCE_INVALID_FORMAT',
      message: 'The supplied catch record reference is not in a valid format.'
    })
  }
}

function channelNotPermittedError() {
  return new ApplicationError({
    category: 'BUSINESS_VALIDATION_FAILURE',
    code: 'CHANNEL_NOT_PERMITTED',
    message: 'The requested channel is not permitted for this client.'
  })
}

function buildNewDraft({
  id,
  catchRecordReference,
  ownerUserId,
  vessel,
  channel,
  createdBySnapshot
}) {
  const now = trustedNowIso()

  return {
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    id,
    catchRecordReference,
    ownerUserId,
    status: PERSISTED_STATUSES.DRAFT,
    version: MIN_EXPECTED_VERSION,
    vessel,
    trip: {},
    pairFishing: { enabled: false, pairVessel: null, pairSkipperName: null },
    gears: [],
    speciesNotLanded: [],
    createdAt: now,
    createdBy: ownerUserId,
    createdBySnapshot,
    channel,
    historySequence: 0,
    updatedAt: now,
    updatedBy: ownerUserId,
    ...NEW_DRAFT_DEFAULTS
  }
}

async function resolveAuthorisedVessel({
  vesselId,
  referenceDataClient,
  authenticationContext,
  correlationId
}) {
  const accessibleVesselIds = await referenceDataClient.listAccessibleVesselIds(
    { correlationId }
  )

  const { result, snapshot } = await resolveVessel({
    id: vesselId,
    path: ['vessel'],
    client: referenceDataClient,
    authenticationContext,
    accessibleVesselIds,
    correlationId
  })

  if (!result.valid) {
    throw new ApplicationError({
      category: 'BUSINESS_VALIDATION_FAILURE',
      code: 'INVALID_VESSEL_SELECTION',
      message: result.issues[0]?.message ?? 'The selected vessel is invalid.',
      details: result.issues
    })
  }

  return { id: vesselId, ...snapshot }
}

async function startIdempotencyClaim({
  db,
  ownerUserId,
  idempotencyKey,
  vesselId,
  catchRecordReference,
  requestedChannel
}) {
  const fingerprint = computeRequestFingerprint({
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.DRAFT_CREATION,
    idempotencyKey,
    allowedFields: DRAFT_CREATION_ALLOWED_FIELDS,
    semanticInput: {
      vesselId,
      ...(catchRecordReference ? { catchRecordReference } : {}),
      ...(requestedChannel ? { channel: requestedChannel } : {})
    }
  })

  const claim = await claimIdempotency(db, {
    ownerUserId,
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.DRAFT_CREATION,
    idempotencyKey,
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

async function referenceAlreadyExists(db, candidate) {
  return Boolean(
    await findCatchRecordByReference(db, { catchRecordReference: candidate })
  )
}

/**
 * Resolves the friendly reference for a new draft: reuses a valid, unique client-supplied value
 * (Step 43) as-is, or falls back to the Step 17 generator when none is supplied.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string|undefined} input.catchRecordReference client-supplied reference, already
 *   format-validated by `validateSuppliedCatchRecordReferenceFormat`
 * @param {object} input.vessel the resolved, authorised vessel
 * @param {string} input.businessTimezone approved business timezone
 * @returns {Promise<string>}
 */
async function resolveCatchRecordReference({
  db,
  catchRecordReference,
  vessel,
  businessTimezone
}) {
  if (catchRecordReference) {
    if (await referenceAlreadyExists(db, catchRecordReference)) {
      throw duplicateCatchRecordReferenceError()
    }

    return catchRecordReference
  }

  return generateCatchRecordReference({
    rss: vessel.rssSnapshot,
    timezone: businessTimezone,
    referenceExists: (candidate) => referenceAlreadyExists(db, candidate)
  })
}

/** Builds, inserts and records the creation history of a new DRAFT; returns the stored record and its id. */
async function persistNewDraft({
  db,
  catchRecordReference,
  ownerUserId,
  vessel,
  vesselId,
  channel,
  authenticationContext,
  callerSnapshot
}) {
  const id = randomUUID()
  const vesselRole = deriveVesselRole({
    vesselId,
    grantedRoles: callerSnapshot.grantedRoles,
    roleName: callerSnapshot.roleName
  })
  const draft = buildNewDraft({
    id,
    catchRecordReference,
    ownerUserId,
    vessel,
    channel,
    createdBySnapshot: buildCreatedBySnapshot({
      userId: ownerUserId,
      displayName: callerSnapshot.displayName,
      vesselRole
    })
  })

  const created = await createCatchRecord(db, draft)

  await appendCatchHistoryEvent(db, {
    catchRecordId: id,
    ownerUserId,
    eventType: CATCH_HISTORY_EVENT_TYPES.DRAFT_CREATED,
    timestamp: draft.createdAt,
    actorUserId: ownerUserId,
    actor: buildCallerActor({
      authenticationContext,
      callerSnapshot,
      vesselId
    }),
    channel
  })

  return { created, id }
}

/** Starts the optional idempotency claim and, on a replay of a stored draft, returns its response. */
async function claimDraftCreation({
  db,
  ownerUserId,
  idempotencyKey,
  vesselId,
  catchRecordReference,
  requestedChannel
}) {
  if (!idempotencyKey) {
    return { idempotency: undefined, replayResponse: undefined }
  }

  const idempotency = await startIdempotencyClaim({
    db,
    ownerUserId,
    idempotencyKey,
    vesselId,
    catchRecordReference,
    requestedChannel
  })

  if (idempotency.claim.outcome === IDEMPOTENCY_CLAIM_OUTCOMES.REPLAY) {
    const existing = await findCatchRecordByIdForOwner(db, {
      id: idempotency.claim.result.id,
      ownerUserId
    })

    if (existing) {
      return {
        idempotency,
        replayResponse: buildStandardSaveResponse(existing)
      }
    }
  }

  return { idempotency, replayResponse: undefined }
}

function validateDraftRequest({
  vesselId,
  requestedChannel,
  clientId,
  channelClientMap,
  suppliedCatchRecordReference
}) {
  requireVesselId(vesselId)

  const resolvedChannel = resolveRecordChannel({
    requestedChannel,
    clientId,
    channelClientMap
  })
  if (!resolvedChannel.ok) {
    throw channelNotPermittedError()
  }

  if (suppliedCatchRecordReference) {
    validateSuppliedCatchRecordReferenceFormat(suppliedCatchRecordReference)
  }

  return resolvedChannel.channel
}

function completeDraftClaim(
  db,
  { ownerUserId, idempotencyKey, idempotency, id, catchRecordReference }
) {
  return completeIdempotencyClaim(db, {
    ownerUserId,
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.DRAFT_CREATION,
    idempotencyKey,
    fingerprint: idempotency.fingerprint,
    result: { id, catchRecordReference },
    allowedResultFields: DRAFT_CREATION_ALLOWED_RESULT_FIELDS
  })
}

async function createNewDraft({
  db,
  referenceDataClient,
  authenticationContext,
  callerSnapshot,
  correlationId,
  ownerUserId,
  vesselId,
  channel,
  suppliedCatchRecordReference,
  businessTimezone
}) {
  const vessel = await resolveAuthorisedVessel({
    vesselId,
    referenceDataClient,
    authenticationContext,
    correlationId
  })

  const catchRecordReference = await resolveCatchRecordReference({
    db,
    catchRecordReference: suppliedCatchRecordReference,
    vessel,
    businessTimezone
  })

  const { created, id } = await persistNewDraft({
    db,
    catchRecordReference,
    ownerUserId,
    vessel,
    vesselId,
    channel,
    authenticationContext,
    callerSnapshot
  })

  return { created, id, catchRecordReference }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {object} input.referenceDataClient Step 15 Reference Data Service client
 * @param {{ userId: string }} input.authenticationContext
 * @param {unknown} input.vesselId client-supplied vessel selection
 * @param {string|undefined} [input.catchRecordReference] optional client-supplied friendly reference
 *   (Step 43). When omitted, the service generates one as before.
 * @param {string|undefined} [input.channel] optional, untrusted requested channel; validated against the
 *   calling client registration (`channelClientMap`), defaulting to that client's configured channel
 * @param {object} [input.callerSnapshot] trusted caller facts (`clientId`, `displayName`, `roleName`,
 *   `grantedRoles`) used for the creator snapshot; no actor is ever read from the request
 * @param {object} [input.channelClientMap] configured client registration to channel policy
 * @param {string|undefined} input.idempotencyKey optional `Idempotency-Key` header value
 * @param {string} input.businessTimezone approved business timezone (`config.get('businessTimezone')`)
 * @param {string} [input.correlationId]
 * @returns {Promise<object>} The approved Step 22 standard save-response shape.
 */
export async function createDraftCatchRecord({
  db,
  referenceDataClient,
  authenticationContext,
  vesselId,
  catchRecordReference: suppliedCatchRecordReference,
  channel: requestedChannel,
  callerSnapshot = {},
  channelClientMap = {},
  idempotencyKey,
  businessTimezone,
  correlationId
}) {
  try {
    const channel = validateDraftRequest({
      vesselId,
      requestedChannel,
      clientId: callerSnapshot.clientId ?? authenticationContext?.clientId,
      channelClientMap,
      suppliedCatchRecordReference
    })

    const ownerUserId = authenticationContext?.userId

    const { idempotency, replayResponse } = await claimDraftCreation({
      db,
      ownerUserId,
      idempotencyKey,
      vesselId,
      catchRecordReference: suppliedCatchRecordReference,
      requestedChannel
    })
    if (replayResponse) {
      trace(logInfo, 'createDraftCatchRecord', SUCCESS, {
        reference: replayResponse.catchRecordReference,
        data: { id: replayResponse.id, replay: true }
      })
      return replayResponse
    }

    const { created, id, catchRecordReference } = await createNewDraft({
      db,
      referenceDataClient,
      authenticationContext,
      callerSnapshot,
      correlationId,
      ownerUserId,
      vesselId,
      channel,
      suppliedCatchRecordReference,
      businessTimezone
    })

    if (idempotencyKey) {
      await completeDraftClaim(db, {
        ownerUserId,
        idempotencyKey,
        idempotency,
        id,
        catchRecordReference
      })
    }

    const response = buildStandardSaveResponse(created)

    trace(logInfo, 'createDraftCatchRecord', SUCCESS, {
      reference: catchRecordReference,
      data: { id, version: response.version }
    })

    return response
  } catch (error) {
    trace(logError, 'createDraftCatchRecord', 'FAILURE', {
      reference: suppliedCatchRecordReference,
      error
    })
    throw error
  }
}
