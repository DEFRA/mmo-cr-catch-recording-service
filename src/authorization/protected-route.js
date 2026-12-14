import { ENTRA_AUTH_STRATEGY } from '#/authentication/entra/entra-auth-strategy.js'
import { isAdminCapabilityId } from './admin-capability-ids.js'
import { findCatalogueCapability } from './capabilities.js'

/**
 * Declares a protected Catch Recording route: it is authenticated by the Entra strategy and carries the
 * single capability that operation requires, as route metadata next to the route itself. Optionally the
 * name of a path parameter that holds the vessel the operation applies to, so the check is limited to
 * roles assigned for that exact vessel.
 *
 * The enforcement plugin refuses to start, and fails closed per request, for any authenticated route that
 * does not carry a catalogue capability - there is no default capability.
 *
 * `additionalCapabilities` names further catalogue capabilities the caller must hold as well (an operation
 * that spans two permissions, such as a catch-entry export); every one of them must be granted.
 *
 * `staffCapability` lets one fisher operation also be performed by staff (Admin UI Support F-5.1): a
 * `staff` caller is then authorized for that admin capability instead of `capability`, and a fisher
 * caller for `capability` as before. Neither kind can use the other's capability.
 *
 * @param {{ capability: Readonly<{ capabilityId: string }>, vesselIdParam?: string,
 *   additionalCapabilities?: ReadonlyArray<Readonly<{ capabilityId: string }>>,
 *   staffCapability?: Readonly<{ capabilityId: string }> }} authorization
 * @param {Object} [options] the remaining Hapi route options (validate, payload, ...)
 * @returns {Object} Hapi route options
 */
export function protectedRoute(
  { capability, vesselIdParam, additionalCapabilities = [], staffCapability },
  options = {}
) {
  return {
    ...options,
    auth: ENTRA_AUTH_STRATEGY,
    app: {
      ...options.app,
      // The identifier only: Hapi clones route metadata, so object identity would not survive it
      requiredCapabilityId: capability.capabilityId,
      ...(vesselIdParam ? { vesselIdParam } : {}),
      ...(staffCapability
        ? { staffCapabilityId: staffCapability.capabilityId }
        : {}),
      ...(additionalCapabilities.length > 0
        ? {
            additionalCapabilityIds: additionalCapabilities.map(
              (additional) => additional.capabilityId
            )
          }
        : {})
    }
  }
}

/**
 * @param {import('@hapi/hapi').Request | import('@hapi/hapi').RequestRoute} source a request or route
 * @returns {{ capability: Readonly<{ capabilityId: string }> | null, vesselIdParam: string | undefined,
 *   additionalCapabilities: ReadonlyArray<Readonly<{ capabilityId: string }>>,
 *   additionalCapabilitiesValid: boolean,
 *   staffCapability: Readonly<{ capabilityId: string }> | null, staffCapabilityValid: boolean }}
 *   `capability` is the catalogue capability the route declares, or null when it declares none or an
 *   identifier outside the approved catalogue; `additionalCapabilitiesValid` is false when any extra
 *   identifier is outside the catalogue
 */
export function readRouteAuthorization(source) {
  const route = source.route ?? source
  const app = route.settings?.app ?? {}

  const additionalCapabilities = (app.additionalCapabilityIds ?? []).map(
    findCatalogueCapability
  )

  return {
    capability: findCatalogueCapability(app.requiredCapabilityId),
    vesselIdParam: app.vesselIdParam,
    additionalCapabilities: additionalCapabilities.filter(Boolean),
    additionalCapabilitiesValid: additionalCapabilities.every(Boolean),
    staffCapability: findCatalogueCapability(app.staffCapabilityId),
    // Only a staff capability may stand in for the fisher one
    staffCapabilityValid:
      app.staffCapabilityId === undefined ||
      isAdminCapabilityId(app.staffCapabilityId)
  }
}
