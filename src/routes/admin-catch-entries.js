import Joi from 'joi'

import { config } from '#/config.js'
import { AdminCapability } from '#/authorization/capabilities.js'
import { protectedRoute } from '#/authorization/protected-route.js'
import { searchAdminCatchEntries } from '#/catch-recording/controller/admin-catch-entries.js'
import { MAX_SEARCH_TERM_LENGTH } from '#/catch-recording/domain/admin-search-text.js'
import {
  CATCH_ENTRY_MAX_PAGE_SIZE,
  CATCH_ENTRY_SORT_KEYS,
  DEFAULT_CATCH_ENTRY_SORT
} from '#/catch-recording/persistence/catch-entries-query.js'

const HTTP_STATUS_OK = 200

const DEFAULT_PAGE_SIZE = 10
const ISO_DATE_INPUT_LENGTH = 10
const MAX_WEIGHT_KG = 1_000_000_000

// An empty value (`s=`) is treated as absent, so a blank search box never narrows or fails the request.
const searchTerm = () =>
  Joi.string().trim().max(MAX_SEARCH_TERM_LENGTH).empty('')

// Calendar validity is checked in the use case so a malformed date is reported as `INVALID_DATE`.
const dateInput = () => Joi.string().trim().max(ISO_DATE_INPUT_LENGTH).empty('')

const weightInput = () => Joi.number().min(0).max(MAX_WEIGHT_KG).empty('')

const sortValues = Object.keys(CATCH_ENTRY_SORT_KEYS).flatMap((key) => [
  key,
  `-${key}`
])

export const searchQuerySchema = Joi.object({
  s: searchTerm(),
  tripEndFrom: dateInput(),
  tripEndTo: dateInput(),
  vessel: searchTerm(),
  adminPort: searchTerm(),
  species: searchTerm(),
  gearType: searchTerm(),
  port: searchTerm(),
  weightMin: weightInput(),
  weightMax: weightInput(),
  page: Joi.number().integer().min(1).default(1),
  pageSize: Joi.number()
    .integer()
    .min(1)
    .max(CATCH_ENTRY_MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),
  sort: Joi.string()
    .valid(...sortValues)
    .default(DEFAULT_CATCH_ENTRY_SORT)
})

async function searchHandler(request, h) {
  const response = await searchAdminCatchEntries({
    db: request.db,
    query: request.query,
    facetCacheTtlSeconds: config.get('adminRoutes.facetCacheTtlSeconds')
  })

  return h
    .response(response)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

/**
 * Staff catch-entry ("Trip breakdown") search (Admin UI Support F-8). Registered only when
 * `ADMIN_ROUTES_ENABLED` is true.
 */
export const adminCatchEntries = [
  {
    method: 'GET',
    path: '/v1/admin/catch-entries',
    options: {
      ...protectedRoute({ capability: AdminCapability.READ_BREAKDOWN }),
      validate: { query: searchQuerySchema }
    },
    handler: searchHandler
  }
]
