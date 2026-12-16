import {
  dependencyUnavailableError,
  upstreamTimeoutError
} from './reference-data-errors.js'
import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'

const LOG_REFERENCE_DATA = 'REFERENCE-DATA'

const HTTP_STATUS_BAD_GATEWAY = 502
const HTTP_STATUS_SERVICE_UNAVAILABLE = 503
const HTTP_STATUS_GATEWAY_TIMEOUT = 504
const RETRYABLE_STATUSES = new Set([
  HTTP_STATUS_BAD_GATEWAY,
  HTTP_STATUS_SERVICE_UNAVAILABLE,
  HTTP_STATUS_GATEWAY_TIMEOUT
])

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function parseBody(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

async function sendRequest(options, { path, correlationId }) {
  const { baseUrl, authorizationHeader, timeoutMs, tracingHeader, fetchFn } =
    options
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    return await fetchFn(`${baseUrl}${path}`, {
      method: 'GET',
      headers: {
        Authorization: authorizationHeader,
        Accept: 'application/json',
        ...(correlationId ? { [tracingHeader]: correlationId } : {})
      },
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

async function attemptGet(options, { path, correlationId }) {
  const response = await sendRequest(options, { path, correlationId })

  if (RETRYABLE_STATUSES.has(response.status)) {
    const error = new Error(
      `Reference Data Service responded with status ${response.status}`
    )
    error.retryableStatus = true
    throw error
  }

  const body = await parseBody(response)
  return { status: response.status, body }
}

async function getWithRetry(options, { path, correlationId }, attempt = 0) {
  const { retryCount, retryDelayMs } = options

  try {
    const result = await attemptGet(options, { path, correlationId })
    logDebug({
      journey: LOG_REFERENCE_DATA,
      entity: LOG_REFERENCE_DATA,
      fn: 'getWithRetry',
      message: 'SUCCESS',
      data: { statusCode: result.status, attempt }
    })
    return result
  } catch (cause) {
    logError({
      journey: LOG_REFERENCE_DATA,
      entity: LOG_REFERENCE_DATA,
      fn: 'getWithRetry',
      message: 'FAILURE',
      data: { attempt, retryable: cause?.retryableStatus === true },
      error: cause
    })
    // Only the explicitly approved 502/503/504 transient statuses are ever retried. A timeout (this
    // attempt's own AbortController firing) and any other network-level failure (DNS, connection
    // refused, etc.) are reported immediately and distinctly - retry behaviour beyond the approved
    // scope is never invented.
    if (cause?.name === 'AbortError') {
      throw upstreamTimeoutError(cause)
    }
    if (cause?.retryableStatus !== true) {
      throw dependencyUnavailableError(cause)
    }

    const isLastAttempt = attempt === retryCount
    if (isLastAttempt) {
      throw dependencyUnavailableError(cause)
    }
    await sleep(retryDelayMs)
    // Recursion (not a loop) for the next attempt: every exit from this function is an explicit
    // `return`/`throw`, and `retryCount` bounds the recursion depth to a small, fixed number.
    return getWithRetry(options, { path, correlationId }, attempt + 1)
  }
}

function guardGetInput(options) {
  if (!options.baseUrl) {
    return dependencyUnavailableError(
      new Error('Reference Data Service is not configured')
    )
  }
  if (!options.authorizationHeader) {
    return dependencyUnavailableError(
      new Error('Reference Data Service caller credential is not available')
    )
  }
  return null
}

/**
 * Framework-neutral internal bounded HTTP adapter for the Reference Data Service. Not part of the
 * public client contract exported by `reference-data-client.js` - each resource module calls `get`
 * internally and interprets the resulting `{ status, body }` itself (404 vs other status, response
 * shape). Never imports Hapi, Boom, or MongoDB.
 *
 * A timeout (the current request's own `AbortController` firing) surfaces as a plain `AbortError` from
 * `fetchFn`, which - like any other network-level rejection - is treated as a non-retryable-in-place
 * failure here and mapped to `upstreamTimeoutError`, distinct from a transient 502/503/504 response
 * (which `getWithRetry` bounded-retries before giving up with `dependencyUnavailableError`).
 *
 * @param {Object} [options]
 * @param {string|null} [options.baseUrl]
 * @param {string|null} [options.authorizationHeader] the inbound caller's `Authorization` header value,
 *   forwarded unchanged; the client is request-scoped so it is never shared between callers
 * @param {number} [options.timeoutMs]
 * @param {number} [options.retryCount]
 * @param {number} [options.retryDelayMs]
 * @param {string} [options.tracingHeader]
 * @param {typeof fetch} [options.fetchFn]
 * @returns {{ get: (input: { path: string, correlationId?: string }) => Promise<{ status: number, body:
 *   unknown }> }}
 */
export function createReferenceDataHttpClient({
  baseUrl = null,
  authorizationHeader = null,
  timeoutMs,
  retryCount = 0,
  retryDelayMs = 0,
  tracingHeader = 'x-cdp-request-id',
  fetchFn = fetch
} = {}) {
  const options = {
    baseUrl,
    authorizationHeader,
    timeoutMs,
    retryCount,
    retryDelayMs,
    tracingHeader,
    fetchFn
  }

  async function get({ path, correlationId } = {}) {
    const guardFailure = guardGetInput(options)
    if (guardFailure) {
      throw guardFailure
    }

    return getWithRetry(options, { path, correlationId })
  }

  return { get }
}
