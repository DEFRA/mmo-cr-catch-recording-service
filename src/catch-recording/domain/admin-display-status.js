/**
 * The admin display status (Admin UI Support F-2.5), derived at query time and never persisted. Separate
 * from the fisher-facing `deriveDisplayStatus` (`Draft | Amended | Submitted | Complete`), which is
 * unchanged.
 */
export const ADMIN_DISPLAY_STATUSES = Object.freeze({
  AMENDED: 'amended',
  LATE: 'late',
  RECEIVED: 'received'
})

/**
 * @param {{ numberOfSubmissions?: unknown, lateSubmission?: unknown }} catchRecord
 * @returns {'amended'|'late'|'received'|null} `null` for a record that has never been submitted
 */
export function deriveAdminDisplayStatus(catchRecord) {
  const submissions = catchRecord?.numberOfSubmissions
  if (
    typeof submissions !== 'number' ||
    !Number.isInteger(submissions) ||
    submissions < 1
  ) {
    return null
  }

  if (submissions > 1) {
    return ADMIN_DISPLAY_STATUSES.AMENDED
  }

  return catchRecord.lateSubmission === true
    ? ADMIN_DISPLAY_STATUSES.LATE
    : ADMIN_DISPLAY_STATUSES.RECEIVED
}
