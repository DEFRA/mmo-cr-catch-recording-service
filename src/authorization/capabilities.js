import { AdminCapabilityId } from './admin-capability-ids.js'
import { createRequiredCapability } from './capability-authorizer.js'

/**
 * The one authoritative catalogue of the approved Catch Recording capabilities. It is closed: there are
 * no aliases, no wildcards and no role-named capabilities. Which role grants which capability is owned by
 * the User Profile Service role definitions, never by this service.
 *
 * The five fisher capabilities are exercised by `user` callers, scoped to their vessels and records. The
 * six `catch-record.admin.*` capabilities are exercised only by `staff` callers and are never vessel or
 * owner scoped (PRD F-1.2, ADR 0002).
 */
export const Capability = Object.freeze({
  READ: createRequiredCapability('catch-record.read'),
  CREATE: createRequiredCapability('catch-record.create'),
  UPDATE: createRequiredCapability('catch-record.update'),
  SUBMIT: createRequiredCapability('catch-record.submit'),
  AMEND: createRequiredCapability('catch-record.amend')
})

export const AdminCapability = Object.freeze({
  READ: createRequiredCapability(AdminCapabilityId.READ),
  READ_HISTORY: createRequiredCapability(AdminCapabilityId.READ_HISTORY),
  READ_BREAKDOWN: createRequiredCapability(AdminCapabilityId.READ_BREAKDOWN),
  NOTE: createRequiredCapability(AdminCapabilityId.NOTE),
  AMEND: createRequiredCapability(AdminCapabilityId.AMEND),
  EXPORT: createRequiredCapability(AdminCapabilityId.EXPORT)
})

const CATALOGUE = new Map(
  [...Object.values(Capability), ...Object.values(AdminCapability)].map(
    (capability) => [capability.capabilityId, capability]
  )
)

/**
 * Resolves a capability identifier (as stored in route metadata, which Hapi clones) back to the one
 * catalogue capability it names.
 *
 * @param {unknown} capabilityId
 * @returns {Readonly<{ capabilityId: string }> | null} null unless it is one of the eleven approved capabilities
 */
export function findCatalogueCapability(capabilityId) {
  return CATALOGUE.get(capabilityId) ?? null
}
