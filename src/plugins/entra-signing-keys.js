import { createJwksClient } from '#/authentication/entra/jwks-client.js'
import { createOidcMetadataClient } from '#/authentication/entra/oidc-metadata-client.js'
import { createSigningKeyProvider } from '#/authentication/entra/signing-key-provider.js'
import { resolveEntraTenants } from '#/authentication/entra/entra-tenants.js'

/**
 * Builds one lazily-loaded Entra signing-key provider for a trusted tenant. Returns `null` when the
 * tenant is not configured (the staff tenant is optional; the customer tenant is only unset in local
 * development), so no signing key can ever be resolved for it. Keys of one tenant are never visible to
 * another tenant's provider.
 *
 * @param {Object} options
 * @param {object} options.entra the `entra` configuration block (shared algorithms and timeouts)
 * @param {{ issuer: string, oidcMetadataUrl: string } | null} [options.tenant] defaults to the user tenant
 */
export function createEntraSigningKeyProvider({
  entra,
  tenant = resolveEntraTenants(entra).user,
  allowHttp = false,
  fetchFn = fetch,
  now,
  logger
}) {
  if (!tenant) {
    return null
  }

  return createSigningKeyProvider({
    metadataClient: createOidcMetadataClient({
      metadataUrl: tenant.oidcMetadataUrl,
      expectedIssuer: tenant.issuer,
      timeoutMs: entra.requestTimeoutMs,
      allowHttp,
      fetchFn
    }),
    jwksClient: createJwksClient({
      timeoutMs: entra.requestTimeoutMs,
      allowedAlgorithms: entra.allowedAlgorithms,
      fetchFn
    }),
    refreshIntervalSeconds: entra.metadataRefreshIntervalSeconds,
    minimumRefreshIntervalSeconds: entra.minimumRefreshIntervalSeconds,
    now,
    logger
  })
}

/**
 * Decorates the server with one lazily-loaded signing-key provider per trusted tenant:
 * `entraSigningKeyProvider` (customer/user tenant) and `entraStaffSigningKeyProvider` (workforce tenant),
 * each `null` when that tenant is not configured. Loading is on first use, so `/health` and public routes
 * never depend on Entra availability.
 */
export const entraSigningKeys = {
  plugin: {
    name: 'entra-signing-keys',
    once: true,
    register: (server, options) => {
      const logger = server.securityTelemetry ?? server.logger
      const { user, staff } = resolveEntraTenants(options.entra)

      server.decorate(
        'server',
        'entraSigningKeyProvider',
        createEntraSigningKeyProvider({ ...options, tenant: user, logger })
      )
      server.decorate(
        'server',
        'entraStaffSigningKeyProvider',
        createEntraSigningKeyProvider({ ...options, tenant: staff, logger })
      )
    }
  }
}
