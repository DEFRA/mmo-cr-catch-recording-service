import { config } from '#/config.js'
import { AdminCapability } from '#/authorization/capabilities.js'
import { protectedRoute } from '#/authorization/protected-route.js'
import {
  exportAdminCatchEntries,
  exportAdminCatchRecords
} from '#/catch-recording/controller/admin-catch-exports.js'
import { recordDataExportAudit } from '#/catch-recording/audit/audit-staff-events.js'
import { getCallerSnapshot } from '#/routes/caller-snapshot.js'
import { searchQuerySchema as catchRecordSearchQuerySchema } from '#/routes/admin-catch-records.js'
import { searchQuerySchema as catchEntrySearchQuerySchema } from '#/routes/admin-catch-entries.js'

const HTTP_STATUS_OK = 200

/**
 * The `TRIP_DATA_EXPORTED` audit (Admin UI Support F-10). The export is recorded as a structured log line
 * carrying the filter names (never their values, which can be personal data), the rows that left the
 * service and the caller, and - while the audit outbox is enabled - as a durable outbox event that also
 * carries the filters, which the audit log needs to show what data left the service.
 */
function buildExportAuditHook(request) {
  const caller = getCallerSnapshot(request)
  const actorUserId = request.auth.credentials.userId

  return async ({ kind, filterNames, filters, rowCount, completed }) => {
    request.logger.info(
      {
        event: 'trip-data-exported',
        exportKind: kind,
        filterNames,
        rowCount,
        completed,
        actorUserId,
        actorRole: caller.roleName
      },
      'trip-data-exported'
    )
    await recordDataExportAudit({
      db: request.db,
      actor: {
        kind: 'staff',
        id: actorUserId,
        displayName: caller.displayName,
        role: caller.roleName
      },
      exportKind: kind,
      filters,
      rowCount,
      completed
    })
  }
}

function toCsvResponse(h, { filename, stream }) {
  return h
    .response(stream)
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .header('Cache-Control', 'no-store')
    .code(HTTP_STATUS_OK)
}

async function exportCatchRecordsHandler(request, h) {
  const result = await exportAdminCatchRecords({
    db: request.db,
    query: request.query,
    maxRows: config.get('adminRoutes.exportMaxRows'),
    timeZone: config.get('businessTimezone'),
    onExported: buildExportAuditHook(request)
  })

  return toCsvResponse(h, result)
}

async function exportCatchEntriesHandler(request, h) {
  const result = await exportAdminCatchEntries({
    db: request.db,
    query: request.query,
    maxRows: config.get('adminRoutes.exportMaxRows'),
    timeZone: config.get('businessTimezone'),
    facetCacheTtlSeconds: config.get('adminRoutes.facetCacheTtlSeconds'),
    onExported: buildExportAuditHook(request)
  })

  return toCsvResponse(h, result)
}

/**
 * The staff CSV exports (Admin UI Support F-9). Registered only when `ADMIN_ROUTES_ENABLED` is true. The
 * literal `/export` segment takes precedence over the `/{reference}` detail route. The entries export
 * needs both `catch-record.admin.export` and `catch-record.admin.read-breakdown`.
 */
export const adminExports = [
  {
    method: 'GET',
    path: '/v1/admin/catch-records/export',
    options: {
      ...protectedRoute({ capability: AdminCapability.EXPORT }),
      validate: { query: catchRecordSearchQuerySchema }
    },
    handler: exportCatchRecordsHandler
  },
  {
    method: 'GET',
    path: '/v1/admin/catch-entries/export',
    options: {
      ...protectedRoute({
        capability: AdminCapability.EXPORT,
        additionalCapabilities: [AdminCapability.READ_BREAKDOWN]
      }),
      validate: { query: catchEntrySearchQuerySchema }
    },
    handler: exportCatchEntriesHandler
  }
]
