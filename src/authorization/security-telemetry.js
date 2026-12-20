import { AccessTokenFailure } from '#/authentication/entra/access-token-validator.js'
import { formatLogMessage } from '#/common/helpers/logging/trace-log.js'

const SAFE_TEXT = /^[A-Za-z0-9._:-]{1,128}$/

// Bounded, stable field allow-list. Anything else (tokens, claims, identifiers, roles, URLs, errors,
// bodies, arbitrary objects) is dropped before it can reach a log line or a metric dimension.
const LOG_FIELDS = Object.freeze([
  'event',
  'component',
  'operation',
  'outcome',
  'reason',
  'category',
  'statusCode',
  'source',
  'status',
  'attempt',
  'cacheState',
  'userRoleCacheState',
  'roleDefinitionsCacheState',
  'roleState',
  'result',
  'staleDefinitionsUsed',
  'definitionsVersion',
  'capability',
  'unknownRoleCount',
  'roleSource',
  'roleCount',
  'receivedRoleCount',
  'rejectedRoleCount',
  'keyCount',
  'durationMs',
  'correlationId',
  'reference',
  'callerKind'
])

// Never part of the DATA token: either already carried elsewhere in the message or not diagnostic.
const NON_DATA_FIELDS = new Set([
  'event',
  'outcome',
  'correlationId',
  'reference'
])

const FALLBACK_LOG = Object.freeze(['SECURITY', 'EVENT', 'emit'])

const CACHE_RESULTS = Object.freeze([
  'hit',
  'miss',
  'expired',
  'stale',
  'over-stale',
  'load',
  'refresh-started',
  'refresh-succeeded',
  'refresh-failed',
  'refresh-coalesced',
  'entry-inserted',
  'entry-replaced',
  'entry-evicted',
  'capacity-reached',
  'stale-used',
  'unexpected-error'
])

/** Event name -> counter, optional latency metric (milliseconds) and the bounded metric dimensions. */
const EVENTS = Object.freeze({
  'auth.token-validation': {
    log: ['AUTHENTICATION', 'TOKEN', 'authenticate'],
    counter: 'authTokenValidations',
    millis: 'authTokenValidationMs',
    dimensions: ['outcome', 'reason']
  },
  'oidc.refresh': {
    log: ['AUTHENTICATION', 'SIGNING-KEYS', 'refreshSigningKeys'],
    counter: 'authSigningKeyRefreshes',
    millis: 'authSigningKeyRefreshMs',
    dimensions: ['outcome', 'reason']
  },
  'oidc.lookup': {
    log: ['AUTHENTICATION', 'SIGNING-KEY', 'getSigningKey'],
    counter: 'authSigningKeyLookups',
    dimensions: ['outcome', 'reason']
  },
  'auth.staff-roles': {
    log: ['AUTHENTICATION', 'STAFF-ROLES', 'readStaffRoles'],
    counter: 'authStaffRoleExtractions',
    dimensions: ['outcome']
  },
  'user-profile.request': {
    log: ['AUTHORIZATION', 'PROFILE-SERVICE', 'request'],
    counter: 'authUserProfileRequests',
    millis: 'authUserProfileRequestMs',
    dimensions: ['operation', 'outcome']
  },
  'user-profile.retry': {
    log: ['AUTHORIZATION', 'PROFILE-SERVICE', 'attemptWithRetries'],
    message: 'RETRY',
    counter: 'authUserProfileRetries',
    dimensions: ['operation']
  },
  'authorization.decision': {
    log: ['AUTHORIZATION', 'CAPABILITY', 'authorize'],
    counter: 'authDecisions',
    millis: 'authDecisionMs',
    dimensions: ['outcome', 'reason']
  },
  'authorization.missing-mapping': {
    log: ['AUTHORIZATION', 'ROUTE', 'capabilityEnforcement'],
    counter: 'authMissingMappings',
    dimensions: []
  },
  'access-response': {
    log: ['AUTHORIZATION', 'ACCESS-RESPONSE', 'onPreResponse'],
    counter: 'authHttpOutcomes',
    dimensions: ['statusCode', 'category']
  }
})

const CACHE_EVENT_PREFIXES = Object.freeze({
  'user-role-cache.': {
    counter: 'authUserRoleCacheEvents',
    log: ['AUTHORIZATION', 'ROLE-ASSIGNMENT-CACHE', 'getUserRoles']
  },
  'role-definitions-cache.': {
    counter: 'authRoleDefinitionsCacheEvents',
    log: ['AUTHORIZATION', 'ROLE-DEFINITIONS-CACHE', 'getRoleDefinitions']
  }
})

/**
 * Maps a token-validation failure reason to a coarse, bounded category for metric dimensions.
 *
 * @param {string} reason an `AccessTokenFailure` value
 * @returns {string}
 */
export function tokenFailureCategory(reason) {
  const F = AccessTokenFailure
  const categories = {
    [F.MISSING_AUTHORIZATION_HEADER]: 'missing',
    [F.MALFORMED_AUTHORIZATION_HEADER]: 'malformed',
    [F.UNSUPPORTED_AUTHENTICATION_SCHEME]: 'malformed',
    [F.MALFORMED_TOKEN]: 'malformed',
    [F.DISALLOWED_ALGORITHM]: 'algorithm',
    [F.MISSING_KEY_ID]: 'key',
    [F.SIGNING_KEY_NOT_FOUND]: 'key',
    [F.SIGNING_KEY_UNAVAILABLE]: 'key-source',
    [F.INVALID_SIGNATURE]: 'signature',
    [F.MISSING_ISSUER]: 'issuer',
    [F.INVALID_ISSUER]: 'issuer',
    [F.MISSING_AUDIENCE]: 'audience',
    [F.INVALID_AUDIENCE]: 'audience',
    [F.EXPIRED_TOKEN]: 'expired',
    [F.TOKEN_NOT_YET_VALID]: 'not-yet-valid',
    [F.MALFORMED_TIME_CLAIM]: 'malformed',
    [F.MISSING_REQUIRED_CLAIM]: 'malformed',
    [F.AUTHENTICATION_NOT_CONFIGURED]: 'key-source'
  }

  return categories[reason] ?? 'identity-claim-or-unexpected'
}

const isSafeValue = (value) =>
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && SAFE_TEXT.test(value))

// Diagnostic claims of a decoded token whose validation failed. They are free text (URLs, space-separated
// scopes), so they are stripped of control characters and truncated rather than held to SAFE_TEXT.
const TOKEN_CLAIM_FIELDS = Object.freeze(['aud', 'iss', 'ver', 'appid', 'scp'])
const MAX_CLAIM_LENGTH = 256
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g

function sanitiseClaim(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (typeof value !== 'string') {
    return undefined
  }
  const text = value.replace(CONTROL_CHARACTERS, '').slice(0, MAX_CLAIM_LENGTH)
  return text.length > 0 ? text : undefined
}

function sanitise(fields) {
  const safe = {}
  for (const name of LOG_FIELDS) {
    if (isSafeValue(fields?.[name])) {
      safe[name] = fields[name]
    }
  }
  for (const name of TOKEN_CLAIM_FIELDS) {
    const claim = sanitiseClaim(fields?.[name])
    if (claim !== undefined) {
      safe[name] = claim
    }
  }
  return safe
}

function metricsFor(safe) {
  const prefix = Object.keys(CACHE_EVENT_PREFIXES).find((candidate) =>
    safe.event?.startsWith(candidate)
  )
  if (prefix) {
    const result = safe.event.slice(prefix.length)
    return CACHE_RESULTS.includes(result)
      ? {
          counter: CACHE_EVENT_PREFIXES[prefix].counter,
          dimensions: { result }
        }
      : null
  }

  const definition = EVENTS[safe.event]
  if (!definition) {
    return null
  }

  const dimensions = {}
  for (const name of definition.dimensions) {
    if (safe[name] !== undefined) {
      dimensions[name] = String(safe[name])
    }
  }
  return { ...definition, dimensions }
}

// Message-only key names that CDP's `user…` obfuscation would otherwise mask (the structured field is unchanged).
const MESSAGE_KEY_ALIASES = Object.freeze({
  userRoleCacheState: 'roleAssignmentCacheState'
})

function buildMessageData(safe) {
  const data = {}
  for (const [name, value] of Object.entries(safe)) {
    if (!NON_DATA_FIELDS.has(name)) {
      data[MESSAGE_KEY_ALIASES[name] ?? name] =
        name === 'durationMs' ? Math.round(Number(value)) : value
    }
  }
  return data
}

/**
 * Builds the `[JOURNEY][REFERENCE][ENTITY][FN][MESSAGE][DATA]` message from already-sanitised fields only.
 * Any caller-supplied free text is ignored, so a message can never carry a token, identifier or error text.
 *
 * @param {Record<string, string | number | boolean>} safe
 * @returns {string}
 */
function buildMessage(safe) {
  const prefix = Object.keys(CACHE_EVENT_PREFIXES).find((candidate) =>
    safe.event?.startsWith(candidate)
  )
  const definition = EVENTS[safe.event]
  const [journey, entity, fn] =
    CACHE_EVENT_PREFIXES[prefix]?.log ?? definition?.log ?? FALLBACK_LOG

  let message
  if (definition?.message) {
    message = definition.message
  } else if (prefix) {
    message = safe.event.slice(prefix.length).toUpperCase()
  } else if (typeof safe.outcome === 'string') {
    message = safe.outcome.toUpperCase()
  } else {
    message = 'EVENT'
  }

  const data = buildMessageData(safe)

  return formatLogMessage({
    journey,
    reference: safe.reference,
    entity,
    fn,
    message,
    data: Object.keys(data).length > 0 ? data : undefined
  })
}

/**
 * The single security-telemetry sink. It is a drop-in structured logger (`debug`/`info`/`warn`/`error`
 * taking `(fields, message)`) that
 *  - keeps only allow-listed, bounded, safe fields (no token, claim, identifier, role, URL or error),
 *  - writes one structured log line through the repository logger, and
 *  - counts the event, and records its latency, through the existing `@defra/cdp-metrics` instance using
 *    only enumerated, low-cardinality dimensions (never a correlation id or an arbitrary value).
 *
 * Telemetry can never change a decision: every failure of the log or metric sink is swallowed.
 *
 * @param {{ logger?: object, metrics?: { counter: Function, millis: Function } }} options
 */
export function createSecurityTelemetry({ logger, metrics } = {}) {
  function emit(level, fields) {
    try {
      const safe = sanitise(fields)
      logger?.[level]?.(safe, buildMessage(safe))

      const definition = metricsFor(safe)
      if (definition && metrics) {
        Promise.resolve(
          metrics.counter(definition.counter, 1, definition.dimensions)
        ).catch(() => {})
        if (definition.millis && typeof safe.durationMs === 'number') {
          Promise.resolve(
            metrics.millis(
              definition.millis,
              safe.durationMs,
              definition.dimensions
            )
          ).catch(() => {})
        }
      }
    } catch {
      // Observability must never alter the outcome of a protected request
    }
  }

  return {
    debug: (fields) => emit('debug', fields),
    info: (fields) => emit('info', fields),
    warn: (fields) => emit('warn', fields),
    error: (fields) => emit('error', fields)
  }
}
