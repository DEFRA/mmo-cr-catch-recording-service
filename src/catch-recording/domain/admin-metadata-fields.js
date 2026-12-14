import { ADMIN_SEARCH_FIELD_NAMES } from './admin-search-text.js'

/**
 * The Admin UI Support metadata stored on a record for the staff read models. It is server-owned
 * evidence that the fisher-facing API never exposes, so the fisher response contract stays unchanged.
 */
export const ADMIN_ONLY_ROOT_FIELDS = Object.freeze([
  'createdBySnapshot',
  'channel',
  'lateSubmission',
  'retainedCatch',
  'receivedAt',
  'amendment',
  'submissions',
  'historySequence',
  ...ADMIN_SEARCH_FIELD_NAMES
])

export const ADMIN_ONLY_VESSEL_FIELDS = Object.freeze([
  'administrationSnapshot',
  'adminPortSnapshot'
])

/**
 * A copy of the record without the admin-only metadata. Never mutates the input.
 *
 * @param {object} catchRecord
 * @returns {object}
 */
export function omitAdminMetadata(catchRecord) {
  const visible = { ...catchRecord }
  for (const field of ADMIN_ONLY_ROOT_FIELDS) {
    delete visible[field]
  }

  if (visible.vessel && typeof visible.vessel === 'object') {
    visible.vessel = { ...visible.vessel }
    for (const field of ADMIN_ONLY_VESSEL_FIELDS) {
      delete visible.vessel[field]
    }
  }

  return visible
}
