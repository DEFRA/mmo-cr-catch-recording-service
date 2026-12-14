/**
 * Identifiers of the six staff capabilities (PRD F-1.2). Kept apart from the capability catalogue so the
 * authorizer can tell staff capabilities from fisher capabilities without importing the catalogue.
 */
export const AdminCapabilityId = Object.freeze({
  READ: 'catch-record.admin.read',
  READ_HISTORY: 'catch-record.admin.read-history',
  READ_BREAKDOWN: 'catch-record.admin.read-breakdown',
  NOTE: 'catch-record.admin.note',
  AMEND: 'catch-record.admin.amend',
  EXPORT: 'catch-record.admin.export'
})

const ADMIN_CAPABILITY_IDS = new Set(Object.values(AdminCapabilityId))

/**
 * @param {unknown} capabilityId
 * @returns {boolean} true only for one of the six exact staff capability identifiers
 */
export const isAdminCapabilityId = (capabilityId) =>
  ADMIN_CAPABILITY_IDS.has(capabilityId)
