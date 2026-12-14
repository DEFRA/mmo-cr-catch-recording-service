/**
 * The kind of caller. It is derived only from the trusted tenant that validated the token (ADR 0002) and
 * never from a claim in the token.
 */
export const CallerKind = Object.freeze({
  USER: 'user',
  STAFF: 'staff'
})

const isPresent = (value) => value !== null && value !== undefined

const TENANT_FIELDS = ['issuer', 'audience', 'oidcMetadataUrl']

function pick(entra, prefix, fallback = {}) {
  const [issuer, audience, oidcMetadataUrl] = TENANT_FIELDS.map((field) => {
    const key = `${prefix}${field[0].toUpperCase()}${field.slice(1)}`
    return entra[key] ?? fallback[field] ?? null
  })
  return { issuer, audience, oidcMetadataUrl }
}

/**
 * The raw `ENTRA_USER_*` set, falling back per value to the deprecated `ENTRA_ISSUER`, `ENTRA_AUDIENCE`
 * and `ENTRA_OIDC_METADATA_URL` names for one release.
 */
export function readUserTenantConfig(entra) {
  return pick(entra, 'user', entra)
}

/** The raw `ENTRA_STAFF_*` set. It has no legacy fallback. */
export function readStaffTenantConfig(entra) {
  return pick(entra, 'staff')
}

export const isTenantConfigured = (tenant) =>
  TENANT_FIELDS.every((field) => isPresent(tenant[field]))

export const isTenantUnset = (tenant) =>
  TENANT_FIELDS.every((field) => !isPresent(tenant[field]))

/**
 * Resolves the trusted tenants from the validated configuration: the customer (`user`) tenant and the
 * optional workforce (`staff`) tenant. A tenant that is not completely configured is `null`; startup
 * validation rejects partial sets, so a `null` staff tenant here means staff access is disabled.
 *
 * @param {object} entra the `entra` configuration block
 * @returns {{ user: object | null, staff: object | null }}
 */
export function resolveEntraTenants(entra) {
  const user = readUserTenantConfig(entra)
  const staff = readStaffTenantConfig(entra)

  return {
    user: isTenantConfigured(user) ? { kind: CallerKind.USER, ...user } : null,
    staff: isTenantConfigured(staff)
      ? { kind: CallerKind.STAFF, ...staff }
      : null
  }
}
