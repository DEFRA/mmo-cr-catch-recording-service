import { ENTRA_AUTH_STRATEGY } from '#/authentication/entra/entra-auth-strategy.js'
import { entraAuthenticationScheme } from '#/authentication/entra/entra-authentication-scheme.js'
import { resolveEntraTenants } from '#/authentication/entra/entra-tenants.js'
import { createTenantAccessTokenValidator } from '#/authentication/entra/tenant-access-token-validator.js'

export { ENTRA_AUTH_STRATEGY }

/**
 * Registers the `entra-bearer` Hapi authentication strategy: validates Entra access tokens locally with
 * the per-tenant signing-key providers (customer `user` tenant and optional workforce `staff` tenant,
 * ADR 0002) and establishes the trusted authenticated-user context - including the caller `kind` taken only
 * from the validating tenant - from `entra.userIdClaim` (`getAuthenticatedUser`). Staff roles come from the `entra.staffRolesClaim` of the
 * validated token. When a tenant is not
 * configured its tokens are rejected (staff disabled: 401), and it never falls back to any other form of
 * authentication.
 */
export const entraAuthentication = {
  plugin: {
    name: 'entra-authentication',
    once: true,
    dependencies: ['entra-signing-keys'],
    register: (server, options) => {
      const { entra, now } = options
      const { user, staff } = resolveEntraTenants(entra)
      const tenants = [
        user && {
          ...user,
          signingKeyProvider: server.entraSigningKeyProvider
        },
        staff && {
          ...staff,
          signingKeyProvider: server.entraStaffSigningKeyProvider
        }
      ].filter(Boolean)
      const validator = createTenantAccessTokenValidator({
        tenants,
        allowedAlgorithms: entra.allowedAlgorithms,
        now
      })

      server.auth.scheme(ENTRA_AUTH_STRATEGY, entraAuthenticationScheme)
      server.auth.strategy(ENTRA_AUTH_STRATEGY, ENTRA_AUTH_STRATEGY, {
        validator,
        userIdClaim: entra.userIdClaim,
        staffRolesClaim: entra.staffRolesClaim ?? undefined,
        telemetry: server.securityTelemetry
      })
    }
  }
}
