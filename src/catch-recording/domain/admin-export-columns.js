import { deriveAdminDisplayStatus } from './admin-display-status.js'
import {
  formatChannel,
  formatExportDate,
  formatGearMeasurements,
  formatNotes,
  formatStatus,
  formatYesNo
} from './export-format.js'

/**
 * The CSV column contracts for the staff exports (Admin UI Support F-9.1, F-9.2): the exact header text,
 * in order, and how each cell is read from a stored row. Pure; nothing here touches a database.
 *
 * `context.timeZone` is the business timezone; `context.notes` (entries export only) are the row's notes,
 * oldest first.
 */

const RECORD_EXPORT_FILENAME_PREFIX = 'catch-records'
const ENTRY_EXPORT_FILENAME_PREFIX = 'catch-entries'

const recordColumn = (header, read) => Object.freeze({ header, read })

export const CATCH_RECORD_EXPORT_COLUMNS = Object.freeze([
  recordColumn('Trip ID', (row) => row.catchRecordReference),
  recordColumn('Trip start date', (row, { timeZone }) =>
    formatExportDate(row.trip?.dateStarted, timeZone)
  ),
  recordColumn('Trip end date', (row, { timeZone }) =>
    formatExportDate(row.trip?.dateEnded, timeZone)
  ),
  recordColumn('Vessel', (row) => row.vessel?.nameSnapshot),
  recordColumn('PLN', (row) => row.vessel?.externalMarkSnapshot),
  recordColumn('RSS', (row) => row.vessel?.rssSnapshot),
  recordColumn('Admin port', (row) => row.vessel?.adminPortSnapshot?.name),
  recordColumn('Created by', (row) => row.createdBySnapshot?.displayName),
  recordColumn('User role', (row) => row.createdBySnapshot?.vesselRole),
  recordColumn('Retained catch', (row) => formatYesNo(row.retainedCatch)),
  recordColumn('Status', (row) => formatStatus(deriveAdminDisplayStatus(row))),
  recordColumn('Submission method', (row) => formatChannel(row.channel)),
  recordColumn('Created on', (row, { timeZone }) =>
    formatExportDate(row.createdAt, timeZone)
  )
])

export const CATCH_ENTRY_EXPORT_COLUMNS = Object.freeze([
  recordColumn('Trip end date', (row, { timeZone }) =>
    formatExportDate(row.tripEndDate, timeZone)
  ),
  recordColumn('Trip ID', (row) => row.reference),
  recordColumn('PLN', (row) => row.vessel?.pln),
  recordColumn('Vessel name', (row) => row.vessel?.name),
  recordColumn('Departure date', (row, { timeZone }) =>
    formatExportDate(row.departureDate, timeZone)
  ),
  recordColumn('Departure port', (row) => row.departurePort?.name),
  recordColumn('Return port', (row) => row.returnPort?.name),
  recordColumn('Species', (row) => row.species?.name),
  recordColumn('FAO code', (row) => row.species?.faoCode),
  recordColumn('Gear type', (row) => row.gear?.name),
  recordColumn('Weight (kg)', (row) => row.weightKg),
  recordColumn('Retained weight (kg)', (row) => row.retainedWeightKg),
  recordColumn('Admin port', (row) => row.adminPort?.name),
  recordColumn('RSS number', (row) => row.vessel?.rssNumber),
  recordColumn('User ID', (row) => row.createdBy?.userId),
  recordColumn('Created by', (row) => row.createdBy?.displayName),
  recordColumn('User role', (row) => row.createdBy?.vesselRole),
  recordColumn('Created on', (row, { timeZone }) =>
    formatExportDate(row.createdAt, timeZone)
  ),
  recordColumn('Received on', (row, { timeZone }) =>
    formatExportDate(row.receivedAt, timeZone)
  ),
  recordColumn('Submission method', (row) => formatChannel(row.channel)),
  recordColumn('Retained catch', (row) => formatYesNo(row.retainedCatch)),
  recordColumn('Trip status', (row) =>
    formatStatus(deriveAdminDisplayStatus(row))
  ),
  recordColumn('Amendment reason', (row) => row.amendmentReason),
  recordColumn('Gear measurements', (row) =>
    formatGearMeasurements(row.gearMeasurements)
  ),
  recordColumn('Gear subrectangle', (row) => row.statisticalRectangle),
  recordColumn(
    'Weight below minimum size (kg)',
    (row) => row.belowMinimumSizeKg
  ),
  recordColumn('Weight discarded (kg)', (row) => row.discardedKg),
  recordColumn('Trip notes', (_row, { timeZone, notes }) =>
    formatNotes(notes ?? [], timeZone)
  )
])

/**
 * @param {'catch-records'|'catch-entries'} kind
 * @param {string} isoDate `yyyy-mm-dd`, the business date of the export
 * @returns {string} `<name>-<yyyy-mm-dd>.csv`
 */
export function buildExportFilename(kind, isoDate) {
  const prefix =
    kind === 'catch-entries'
      ? ENTRY_EXPORT_FILENAME_PREFIX
      : RECORD_EXPORT_FILENAME_PREFIX

  return `${prefix}-${isoDate}.csv`
}
