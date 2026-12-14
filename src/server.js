import Hapi from '@hapi/hapi'

import { secureContext } from '@defra/hapi-secure-context'

import { config, isLocalRuntime } from '#/config.js'
import { router } from '#/plugins/router.js'
import { requestLogger } from '#/plugins/request-logger.js'
import { mongoDb } from '#/plugins/mongodb.js'
import { errorMapping } from '#/plugins/error-mapping.js'
import { securityTelemetry } from '#/plugins/security-telemetry.js'
import { auditOutbox } from '#/plugins/audit-outbox.js'
import { entraSigningKeys } from '#/plugins/entra-signing-keys.js'
import { entraAuthentication } from '#/plugins/entra-authentication.js'
import { userProfile } from '#/plugins/user-profile-client.js'
import { userRoleCache } from '#/plugins/user-role-cache.js'
import { roleDefinitionsCache } from '#/plugins/role-definitions-cache.js'
import { capabilityAuthorizer } from '#/plugins/capability-authorizer.js'
import { capabilityEnforcement } from '#/plugins/capability-enforcement.js'
import { referenceDataPlugin } from '#/catch-recording/controller/reference-data-plugin.js'
import { catchArtifactPlugin } from '#/catch-recording/controller/catch-artifact-plugin.js'
import { failAction } from '#/common/helpers/fail-action.js'
import { pulse } from '#/plugins/pulse.js'
import { requestTracing } from '#/plugins/request-tracing.js'
import { metrics } from '@defra/cdp-metrics'

function serverOptions() {
  return {
    host: config.get('host'),
    port: config.get('port'),
    routes: {
      validate: {
        options: {
          abortEarly: false
        },
        failAction
      },
      security: {
        hsts: {
          maxAge: 31536000,
          includeSubDomains: true,
          preload: false
        },
        xss: 'enabled',
        noSniff: true,
        xframe: true
      }
    },
    router: {
      stripTrailingSlash: true
    }
  }
}

/** Entra authentication, User Profile Service, caches and capability enforcement, in dependency order. */
function authorizationPlugins() {
  return [
    {
      plugin: entraSigningKeys,
      options: { entra: config.get('entra'), allowHttp: isLocalRuntime }
    },
    {
      plugin: entraAuthentication,
      options: { entra: config.get('entra') }
    },
    {
      plugin: userProfile,
      options: {
        ...config.get('authorization'),
        tracingHeader: config.get('tracing.header')
      }
    },
    {
      plugin: userRoleCache,
      options: {
        ttlSeconds: config.get('authorization.userRoleCacheTtlSeconds'),
        maximumEntries: config.get('authorization.userRoleCacheMaximumEntries')
      }
    },
    {
      plugin: roleDefinitionsCache,
      options: {
        serviceId: config.get('authorization.serviceId'),
        ttlSeconds: config.get('authorization.roleDefinitionsCacheTtlSeconds'),
        maximumStaleSeconds: config.get(
          'authorization.roleDefinitionsCacheMaximumStaleSeconds'
        )
      }
    },
    capabilityAuthorizer,
    capabilityEnforcement
  ]
}

export async function createServer() {
  const server = Hapi.server(serverOptions())

  // Hapi Plugins:
  // requestLogger       - automatically logs incoming requests
  // requestTracing      - trace header logging and propagation
  // secureContext       - loads CA certificates from environment config
  // pulse               - provides shutdown handlers
  // mongoDb             - sets up mongo connection pool and attaches to `server` and `request` objects
  // auditOutbox         - switches audit event emission on and runs the outbox relay to the User Profile
  //                       Service; does nothing while AUDIT_OUTBOX_ENABLED is false
  // errorMapping        - central onPreResponse boundary mapping errors to the safe public HTTP contract
  // securityTelemetry   - decorates `server.securityTelemetry`: the bounded, privacy-safe logging and
  //                       metrics sink shared by every authentication and authorization component
  // entraSigningKeys    - decorates `server.entraSigningKeyProvider`, the shared lazily-loaded Entra OIDC
  //                       metadata/JWKS signing-key provider (not yet used to validate tokens)
  // entraAuthentication - registers the `entra-bearer` Hapi auth strategy (local Entra access-token
  //                       validation); dormant until a route opts in
  // userProfile         - decorates `server.userProfileClient`, the shared User Profile Service transport
  //                       client (user roles and role definitions); not yet used by any request path
  // userRoleCache       - decorates `server.userRoleCache`, the bounded process-local user-role cache
  //                       (validated assignments only); not yet used by any request path
  // roleDefinitionsCache - decorates `server.roleDefinitionsCache`, the single role-to-capability snapshot
  //                       cache; attempts one best-effort load after start; not yet used by any request path
  // capabilityAuthorizer - decorates `server.capabilityAuthorizer`, the stateless any-role-grants capability
  //                       engine over the two caches; not yet applied to any endpoint
  // capabilityEnforcement - the single onPostAuth capability check for every authenticated route (route
  //                       metadata via `protectedRoute`); fails closed and refuses to start on a protected
  //                       route without a catalogue capability
  // referenceDataPlugin  - decorates `request.referenceDataClient` with a request-scoped Reference Data
  //                        Service client that forwards the inbound caller's Authorization header
  // catchArtifactPlugin  - decorates `request.catchArtifactStore` with the Step 33 S3-compatible
  //                        CatchArtifact storage adapter (built once from config)
  // router              - routes used in the app
  await server.register([
    requestLogger,
    requestTracing,
    metrics,
    secureContext,
    pulse,
    {
      plugin: mongoDb,
      options: config.get('mongo')
    },
    securityTelemetry,
    {
      plugin: auditOutbox,
      options: {
        audit: config.get('audit'),
        userProfile: {
          baseUrl: config.get('authorization.userProfileBaseUrl'),
          serviceToken: config.get('authorization.userProfileServiceToken')
        }
      }
    },
    errorMapping,
    ...authorizationPlugins(),
    {
      plugin: referenceDataPlugin,
      options: {
        ...config.get('referenceData'),
        tracingHeader: config.get('tracing.header')
      }
    },
    {
      plugin: catchArtifactPlugin,
      options: config.get('catchArtifacts')
    },
    router
  ])

  return server
}
