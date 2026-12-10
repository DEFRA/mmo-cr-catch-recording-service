import { createReferenceDataClient } from '#/catch-recording/reference-data/reference-data-client.js'

/**
 * Decorates `request.referenceDataClient` with a request-scoped Reference Data Service client built from
 * `options` (`config.get('referenceData')` plus the shared tracing header) and the inbound request's own
 * `Authorization` header, which is forwarded unchanged. The client (and so the caller's credential) is
 * never shared between requests.
 */
export const referenceDataPlugin = {
  plugin: {
    name: 'reference-data',
    once: true,
    register: (server, options) => {
      server.decorate(
        'request',
        'referenceDataClient',
        (request) =>
          createReferenceDataClient({
            ...options,
            authorizationHeader: request.headers.authorization
          }),
        {
          apply: true
        }
      )
    }
  }
}
