import Joi from 'joi'
import { getTraceId } from '@defra/hapi-tracing'

import { config } from '#/config.js'
import { createDraftCatchRecord } from '#/catch-recording/controller/create-draft-catch-record.js'
import { abandonDraftCatchRecord } from '#/catch-recording/controller/abandon-draft-catch-record.js'
import {
  saveCatchRecordSection,
  SECTION_ALLOW_LIST
} from '#/catch-recording/controller/save-catch-record-section.js'
import { listCatchRecords } from '#/catch-recording/controller/list-catch-records.js'
import { retrieveCatchRecord } from '#/catch-recording/controller/retrieve-catch-record.js'
import { replaceCatchRecord } from '#/catch-recording/controller/replace-catch-record.js'
import { getCatchRecordHistory } from '#/catch-recording/controller/catch-record-history.js'
import { submitCatchRecord } from '#/catch-recording/controller/submit-catch-record.js'
import { listSubmissionArtifacts } from '#/catch-recording/controller/list-submission-artifacts.js'
import { retrieveSubmissionArtifact } from '#/catch-recording/controller/retrieve-submission-artifact.js'
import { getCallerSnapshot } from './caller-snapshot.js'
import { CHANNEL_VALUES } from '#/catch-recording/domain/channel-policy.js'
import { AdminCapability, Capability } from '#/authorization/capabilities.js'
import { protectedRoute } from '#/authorization/protected-route.js'
import { startCatchRecordEdit } from '#/catch-recording/controller/start-catch-record-edit.js'
import { MAX_IDEMPOTENCY_KEY_LENGTH } from '#/catch-recording/persistence/idempotency-key.js'
import { PERSISTED_STATUSES } from '#/catch-recording/domain/lifecycle-status.js'
import { CATCH_RECORD_REFERENCE_PATTERN } from '#/catch-recording/domain/catch-record-reference.js'
import { PUBLIC_ARTIFACT_TYPES } from '#/catch-recording/artifact/artifact-keys.js'

const HTTP_STATUS_OK = 200
const HTTP_STATUS_CREATED = 201
const HTTP_STATUS_NO_CONTENT = 204

/** The single-resource Catch Record path, shared by every `GET`/`PUT`/`DELETE`/`PATCH` route that
 * addresses one Catch Record by ID - defined once to avoid duplicating the literal across routes. */
const CATCH_RECORD_PATH = '/v1/catch-records/{catchRecordId}'

/** Step 30 approved mobile complete-replacement payload ceiling (user-confirmed, no earlier approved
 * value existed): 1 MB. */
const MAX_COMPLETE_REPLACEMENT_PAYLOAD_BYTES = 1_048_576

/** Step 28/31 approved bounded-list-page-size contract (user-confirmed, no earlier approved value
 * existed) - deliberately shared by both bounded-list endpoints in this phase (listing and history). */
const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_QUERY_LIMIT = 100

const listCatchRecordsQuerySchema = Joi.object({
  limit: Joi.number()
    .integer()
    .min(1)
    .max(MAX_LIST_QUERY_LIMIT)
    .default(DEFAULT_LIST_LIMIT),
  status: Joi.string().valid(...Object.values(PERSISTED_STATUSES))
})

async function listCatchRecordsHandler(request, h) {
  const response = await listCatchRecords({
    db: request.db,
    authenticationContext: request.auth.credentials,
    limit: request.query.limit,
    status: request.query.status
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

const createDraftHeadersSchema = Joi.object({
  'idempotency-key': Joi.string()
    .trim()
    .min(1)
    .max(MAX_IDEMPOTENCY_KEY_LENGTH)
    .optional()
}).unknown(true)

const createDraftPayloadSchema = Joi.object({
  vesselId: Joi.string().trim().min(1).required(),
  // Step 43: optional client-supplied friendly reference. Format-validated here against the exact same
  // pattern the service's own generator produces; uniqueness is a persistence-backed concern handled by
  // the controller, not expressible in a Joi schema.
  catchRecordReference: Joi.string()
    .trim()
    .pattern(CATCH_RECORD_REFERENCE_PATTERN)
    .optional(),
  // Optional and untrusted: the controller validates it against the calling client registration
  // (`CHANNEL_CLIENT_MAP`) and rejects a value that client may not use. No other body field - in
  // particular no actor - is read.
  channel: Joi.string()
    .valid(...CHANNEL_VALUES)
    .optional()
}).required()

async function createDraftCatchRecordHandler(request, h) {
  const response = await createDraftCatchRecord({
    db: request.db,
    referenceDataClient: request.referenceDataClient,
    authenticationContext: request.auth.credentials,
    vesselId: request.payload?.vesselId,
    catchRecordReference: request.payload?.catchRecordReference,
    channel: request.payload?.channel,
    callerSnapshot: getCallerSnapshot(request),
    channelClientMap: config.get('channelClientMap'),
    idempotencyKey: request.headers['idempotency-key'],
    businessTimezone: config.get('businessTimezone'),
    correlationId: getTraceId()
  })

  return h.response(response).code(HTTP_STATUS_CREATED)
}

const catchRecordIdParamsSchema = Joi.object({
  catchRecordId: Joi.string().trim().min(1).required()
})

async function retrieveCatchRecordHandler(request, h) {
  const response = await retrieveCatchRecord({
    db: request.db,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

// `limit` is the original form and is mutually exclusive with the additive `page`/`pageSize` form (F-6.4)
const catchRecordHistoryQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(MAX_LIST_QUERY_LIMIT),
  page: Joi.number().integer().min(1),
  pageSize: Joi.number().integer().min(1).max(MAX_LIST_QUERY_LIMIT)
})
  .nand('limit', 'page')
  .nand('limit', 'pageSize')

async function getCatchRecordHistoryHandler(request, h) {
  const { limit, page, pageSize } = request.query
  const isPaginated = page !== undefined || pageSize !== undefined

  const response = await getCatchRecordHistory({
    db: request.db,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    ...(isPaginated
      ? { page: page ?? 1, pageSize: pageSize ?? DEFAULT_LIST_LIMIT }
      : { limit: limit ?? DEFAULT_LIST_LIMIT })
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

const expectedVersionHeadersSchema = Joi.object({
  'if-match': Joi.string()
    .trim()
    .pattern(/^[1-9]\d*$/)
    .required()
}).unknown(true)

// Step 30: Joi validates only the HTTP/transport shape of each client-owned section (object vs. array,
// no unknown root property) - the approved reusable business validation (`validateCatchRecord`) and
// complete-object normalisation (`normaliseCatchRecord`) own every structural/business rule below that.
// The outer schema's default unknown-key rejection is the first of three independent server-owned-field
// defences (see `replace-catch-record.js`'s module docstring).
const completeReplacementPayloadSchema = Joi.object({
  vessel: Joi.object().unknown(true).required(),
  trip: Joi.object().unknown(true).required(),
  pairFishing: Joi.object().unknown(true).required(),
  gears: Joi.array().items(Joi.object().unknown(true)).required(),
  speciesNotLanded: Joi.array().items(Joi.object().unknown(true)).required()
}).required()

async function replaceCatchRecordHandler(request, h) {
  const response = await replaceCatchRecord({
    db: request.db,
    referenceDataClient: request.referenceDataClient,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    expectedVersion: Number(request.headers['if-match']),
    payload: request.payload,
    businessTimezone: config.get('businessTimezone'),
    callerSnapshot: getCallerSnapshot(request),
    correlationId: getTraceId()
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

async function abandonDraftCatchRecordHandler(request, h) {
  await abandonDraftCatchRecord({
    db: request.db,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    expectedVersion: Number(request.headers['if-match'])
  })

  return h.response().code(HTTP_STATUS_NO_CONTENT)
}

// `gears` and `speciesNotLanded` are collection-valued sections (Step 23 / Step 27 redesign): their
// `data` is an ordered array, while every other approved section's `data` is a single nested object. The
// conditional keeps both transport shapes validated explicitly - a malformed `data` shape for the given
// `section` is rejected here with a safe 400, before the handler/normaliser ever sees it.
const ARRAY_VALUED_SECTIONS = ['gears', 'speciesNotLanded']

const sectionPatchPayloadSchema = Joi.object({
  section: Joi.string()
    .valid(...SECTION_ALLOW_LIST)
    .required(),
  data: Joi.when('section', {
    is: Joi.valid(...ARRAY_VALUED_SECTIONS),
    then: Joi.array().items(Joi.object().unknown(true)).required(),
    otherwise: Joi.object().unknown(true).required()
  })
}).required()

async function saveCatchRecordSectionHandler(request, h) {
  const response = await saveCatchRecordSection({
    db: request.db,
    referenceDataClient: request.referenceDataClient,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    expectedVersion: Number(request.headers['if-match']),
    section: request.payload.section,
    data: request.payload.data,
    businessTimezone: config.get('businessTimezone'),
    callerSnapshot: getCallerSnapshot(request),
    correlationId: getTraceId()
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

// Step 34/38: the submission/resubmission `Idempotency-Key` header is optional, mirroring the Step 18
// first-draft-creation precedent (`createDraftHeadersSchema`) - applied only when the caller supplies
// one, never required for symmetry alone.
const submissionHeadersSchema = Joi.object({
  'if-match': Joi.string()
    .trim()
    .pattern(/^[1-9]\d*$/)
    .required(),
  'idempotency-key': Joi.string()
    .trim()
    .min(1)
    .max(MAX_IDEMPOTENCY_KEY_LENGTH)
    .optional()
}).unknown(true)

/** Amendment reason: 1-500 characters of plain text (after trimming) - no control or format characters. */
const MAX_AMENDMENT_REASON_LENGTH = 500
const AMENDMENT_REASON_PATTERN = /^[^\p{C}]+$/u

const startEditPayloadSchema = Joi.object({
  amendmentReason: Joi.string()
    .trim()
    .min(1)
    .max(MAX_AMENDMENT_REASON_LENGTH)
    .pattern(AMENDMENT_REASON_PATTERN)
    .required()
}).required()

async function submitCatchRecordHandler(request, h) {
  const response = await submitCatchRecord({
    db: request.db,
    referenceDataClient: request.referenceDataClient,
    catchArtifactStore: request.catchArtifactStore,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    expectedVersion: Number(request.headers['if-match']),
    idempotencyKey: request.headers['idempotency-key'],
    maxPdfRenderedItems: config.get('catchArtifacts.maxPdfRenderedItems'),
    businessTimezone: config.get('businessTimezone'),
    lateSubmissionThresholdDays: config.get('lateSubmissionThresholdDays'),
    callerSnapshot: getCallerSnapshot(request),
    correlationId: getTraceId(),
    logger: request.logger
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

async function listSubmissionArtifactsHandler(request, h) {
  const response = await listSubmissionArtifacts({
    db: request.db,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

// Step 35: a positive-integer submission number and an explicit, closed artifact-type allow-list - no
// case/alias behaviour, no coercion beyond Joi's standard numeric-string conversion.
const submissionArtifactParamsSchema = Joi.object({
  catchRecordId: Joi.string().trim().min(1).required(),
  submissionNumber: Joi.number().integer().min(1).max(1000).required(),
  artifactType: Joi.string()
    .valid(...Object.keys(PUBLIC_ARTIFACT_TYPES))
    .required()
})

async function retrieveSubmissionArtifactHandler(request, h) {
  const { body, contentType, filename } = await retrieveSubmissionArtifact({
    db: request.db,
    catchArtifactStore: request.catchArtifactStore,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    submissionNumber: request.params.submissionNumber,
    artifactType: request.params.artifactType
  })

  return h
    .response(body)
    .type(contentType)
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .code(HTTP_STATUS_OK)
}

// Step 37: reuses the identical expected-version + optional-idempotency-key header shape as
// submission - no new header contract is introduced.
async function startCatchRecordEditHandler(request, h) {
  const response = await startCatchRecordEdit({
    db: request.db,
    authenticationContext: request.auth.credentials,
    catchRecordId: request.params.catchRecordId,
    expectedVersion: Number(request.headers['if-match']),
    amendmentReason: request.payload.amendmentReason,
    callerSnapshot: getCallerSnapshot(request),
    idempotencyKey: request.headers['idempotency-key']
  })

  return h.response(response).code(HTTP_STATUS_OK)
}

/**
 * Step 17/18/19/20/21/28: `GET`/`POST`/`DELETE`/`PATCH /v1/catch-records[/{catchRecordId}]`.
 *
 * Thin handlers only: Joi validates the transport shape, every route is `protectedRoute`-declared
 * (Entra authentication plus exactly one approved capability, enforced before validation), and all business orchestration lives in the dedicated controller
 * modules under `src/catch-recording/controller/`.
 */
export const catchRecords = [
  {
    method: 'GET',
    path: '/v1/catch-records',
    options: {
      ...protectedRoute({ capability: Capability.READ }),
      validate: {
        query: listCatchRecordsQuerySchema
      }
    },
    handler: listCatchRecordsHandler
  },
  {
    method: 'POST',
    path: '/v1/catch-records',
    options: {
      ...protectedRoute({ capability: Capability.CREATE }),
      validate: {
        headers: createDraftHeadersSchema,
        payload: createDraftPayloadSchema
      }
    },
    handler: createDraftCatchRecordHandler
  },
  {
    method: 'GET',
    path: CATCH_RECORD_PATH,
    options: {
      ...protectedRoute({ capability: Capability.READ }),
      validate: {
        params: catchRecordIdParamsSchema
      }
    },
    handler: retrieveCatchRecordHandler
  },
  {
    method: 'PUT',
    path: CATCH_RECORD_PATH,
    options: {
      ...protectedRoute({
        capability: Capability.UPDATE,
        staffCapability: AdminCapability.AMEND
      }),
      payload: { maxBytes: MAX_COMPLETE_REPLACEMENT_PAYLOAD_BYTES },
      validate: {
        params: catchRecordIdParamsSchema,
        headers: expectedVersionHeadersSchema,
        payload: completeReplacementPayloadSchema
      }
    },
    handler: replaceCatchRecordHandler
  },
  {
    method: 'GET',
    path: `${CATCH_RECORD_PATH}/history`,
    options: {
      ...protectedRoute({ capability: Capability.READ }),
      validate: {
        params: catchRecordIdParamsSchema,
        query: catchRecordHistoryQuerySchema
      }
    },
    handler: getCatchRecordHistoryHandler
  },
  {
    method: 'DELETE',
    path: CATCH_RECORD_PATH,
    options: {
      ...protectedRoute({ capability: Capability.UPDATE }),
      validate: {
        params: catchRecordIdParamsSchema,
        headers: expectedVersionHeadersSchema
      }
    },
    handler: abandonDraftCatchRecordHandler
  },
  {
    method: 'PATCH',
    path: CATCH_RECORD_PATH,
    options: {
      ...protectedRoute({
        capability: Capability.UPDATE,
        staffCapability: AdminCapability.AMEND
      }),
      validate: {
        params: catchRecordIdParamsSchema,
        headers: expectedVersionHeadersSchema,
        payload: sectionPatchPayloadSchema
      }
    },
    handler: saveCatchRecordSectionHandler
  },
  {
    method: 'POST',
    path: `${CATCH_RECORD_PATH}/submission`,
    options: {
      ...protectedRoute({
        capability: Capability.SUBMIT,
        staffCapability: AdminCapability.AMEND
      }),
      validate: {
        params: catchRecordIdParamsSchema,
        headers: submissionHeadersSchema
      }
    },
    handler: submitCatchRecordHandler
  },
  {
    method: 'GET',
    path: `${CATCH_RECORD_PATH}/submissions`,
    options: {
      ...protectedRoute({ capability: Capability.READ }),
      validate: {
        params: catchRecordIdParamsSchema
      }
    },
    handler: listSubmissionArtifactsHandler
  },
  {
    method: 'GET',
    path: `${CATCH_RECORD_PATH}/submissions/{submissionNumber}/{artifactType}`,
    options: {
      ...protectedRoute({ capability: Capability.READ }),
      validate: {
        params: submissionArtifactParamsSchema
      }
    },
    handler: retrieveSubmissionArtifactHandler
  },
  {
    method: 'POST',
    path: `${CATCH_RECORD_PATH}/edit-start`,
    options: {
      ...protectedRoute({
        capability: Capability.AMEND,
        staffCapability: AdminCapability.AMEND
      }),
      validate: {
        params: catchRecordIdParamsSchema,
        headers: submissionHeadersSchema,
        payload: startEditPayloadSchema
      }
    },
    handler: startCatchRecordEditHandler
  }
]
