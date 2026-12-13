import Joi from 'joi'

import { AdminCapability } from '#/authorization/capabilities.js'
import { protectedRoute } from '#/authorization/protected-route.js'
import { getAdminCatchRecordHistory } from '#/catch-recording/controller/admin-catch-record-history.js'
import {
  listAdminSubmissions,
  retrieveAdminSubmissionArtifact
} from '#/catch-recording/controller/admin-catch-record-submissions.js'
import {
  getAdminCatchRecord,
  searchAdminCatchRecords
} from '#/catch-recording/controller/admin-catch-records.js'
import { ADMIN_DISPLAY_STATUSES } from '#/catch-recording/domain/admin-display-status.js'
import { MAX_SEARCH_TERM_LENGTH } from '#/catch-recording/domain/admin-search-text.js'
import { CATCH_RECORD_REFERENCE_PATTERN } from '#/catch-recording/domain/catch-record-reference.js'
import { CHANNEL_VALUES } from '#/catch-recording/domain/channel-policy.js'
import {
  ADMIN_MAX_PAGE_SIZE,
  ADMIN_SORT_KEYS
} from '#/catch-recording/persistence/catch-admin-query.js'

const HTTP_STATUS_OK = 200

const DEFAULT_PAGE_SIZE = 10
const DEFAULT_HISTORY_PAGE_SIZE = 5
const MAX_SUBMISSION_NUMBER = 1000
const ISO_DATE_INPUT_LENGTH = 10

const ADMIN_CATCH_RECORDS_PATH = '/v1/admin/catch-records'

// An empty value (`s=`) is treated as absent, so a blank search box never narrows or fails the request.
const searchTerm = () =>
  Joi.string().trim().max(MAX_SEARCH_TERM_LENGTH).empty('')

// Calendar validity is checked in the use case so a malformed date is reported as `INVALID_DATE`.
const dateInput = () => Joi.string().trim().max(ISO_DATE_INPUT_LENGTH).empty('')

const idFilter = () => Joi.string().trim().min(1).max(128).empty('')

const sortValues = Object.keys(ADMIN_SORT_KEYS).flatMap((key) => [
  key,
  `-${key}`
])

const searchQuerySchema = Joi.object({
  s: searchTerm(),
  tripEndFrom: dateInput(),
  tripEndTo: dateInput(),
  vessel: searchTerm(),
  vesselId: idFilter(),
  createdBy: searchTerm(),
  createdByUserId: idFilter(),
  status: Joi.array()
    .items(Joi.string().valid(...Object.values(ADMIN_DISPLAY_STATUSES)))
    .single()
    .max(Object.values(ADMIN_DISPLAY_STATUSES).length),
  channel: Joi.array()
    .items(Joi.string().valid(...CHANNEL_VALUES))
    .single()
    .max(CHANNEL_VALUES.length),
  adminPort: searchTerm(),
  page: Joi.number().integer().min(1).default(1),
  pageSize: Joi.number()
    .integer()
    .min(1)
    .max(ADMIN_MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),
  sort: Joi.string()
    .valid(...sortValues)
    .default('tripEndDate')
})

const detailParamsSchema = Joi.object({
  reference: Joi.string()
    .trim()
    .uppercase()
    .pattern(CATCH_RECORD_REFERENCE_PATTERN)
    .required()
})

const submissionParamsSchema = detailParamsSchema.keys({
  submissionNumber: Joi.number()
    .integer()
    .min(1)
    .max(MAX_SUBMISSION_NUMBER)
    .required()
})

const historyQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  pageSize: Joi.number()
    .integer()
    .min(1)
    .max(ADMIN_MAX_PAGE_SIZE)
    .default(DEFAULT_HISTORY_PAGE_SIZE)
})

const detailQuerySchema = Joi.object({
  submission: Joi.number().integer().min(1).max(MAX_SUBMISSION_NUMBER)
})

async function searchHandler(request, h) {
  const response = await searchAdminCatchRecords({
    db: request.db,
    query: request.query
  })

  return h
    .response(response)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

async function submissionsHandler(request, h) {
  const response = await listAdminSubmissions({
    db: request.db,
    reference: request.params.reference
  })

  return h
    .response(response)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

async function historyHandler(request, h) {
  const response = await getAdminCatchRecordHistory({
    db: request.db,
    reference: request.params.reference,
    page: request.query.page,
    pageSize: request.query.pageSize
  })

  return h
    .response(response)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

const artifactHandler = (artifactType) => async (request, h) => {
  const { body, contentType, filename } = await retrieveAdminSubmissionArtifact(
    {
      db: request.db,
      catchArtifactStore: request.catchArtifactStore,
      reference: request.params.reference,
      submissionNumber: request.params.submissionNumber,
      artifactType
    }
  )

  return h
    .response(body)
    .type(contentType)
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

async function detailHandler(request, h) {
  const response = await getAdminCatchRecord({
    db: request.db,
    catchArtifactStore: request.catchArtifactStore,
    reference: request.params.reference,
    submission: request.query.submission
  })

  return h
    .response(response)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

/**
 * The staff catch-record read routes (Admin UI Support F-3). Registered only when
 * `ADMIN_ROUTES_ENABLED` is set; each requires `catch-record.admin.read` for a staff caller.
 */
export const adminCatchRecords = [
  {
    method: 'GET',
    path: ADMIN_CATCH_RECORDS_PATH,
    options: {
      ...protectedRoute({ capability: AdminCapability.READ }),
      validate: { query: searchQuerySchema }
    },
    handler: searchHandler
  },
  {
    method: 'GET',
    path: `${ADMIN_CATCH_RECORDS_PATH}/{reference}`,
    options: {
      ...protectedRoute({ capability: AdminCapability.READ }),
      validate: { params: detailParamsSchema, query: detailQuerySchema }
    },
    handler: detailHandler
  },
  {
    method: 'GET',
    path: `${ADMIN_CATCH_RECORDS_PATH}/{reference}/submissions`,
    options: {
      ...protectedRoute({ capability: AdminCapability.READ }),
      validate: { params: detailParamsSchema }
    },
    handler: submissionsHandler
  },
  {
    method: 'GET',
    path: `${ADMIN_CATCH_RECORDS_PATH}/{reference}/history`,
    options: {
      ...protectedRoute({ capability: AdminCapability.READ_HISTORY }),
      validate: { params: detailParamsSchema, query: historyQuerySchema }
    },
    handler: historyHandler
  },
  {
    method: 'GET',
    path: `${ADMIN_CATCH_RECORDS_PATH}/{reference}/submissions/{submissionNumber}/pdf`,
    options: {
      ...protectedRoute({ capability: AdminCapability.EXPORT }),
      validate: { params: submissionParamsSchema }
    },
    handler: artifactHandler('pdf')
  },
  {
    method: 'GET',
    path: `${ADMIN_CATCH_RECORDS_PATH}/{reference}/submissions/{submissionNumber}/json`,
    options: {
      ...protectedRoute({ capability: AdminCapability.EXPORT }),
      validate: { params: submissionParamsSchema }
    },
    handler: artifactHandler('json')
  }
]
