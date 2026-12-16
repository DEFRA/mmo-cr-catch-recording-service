import { readBoundedText } from '#/common/helpers/http/read-bounded-text.js'
import {
  logDebug,
  logError,
  logWarn
} from '#/common/helpers/logging/trace-log.js'

const AUDIT_EVENTS_PATH = '/v1/audit-events'
const MAXIMUM_EVENTS_PER_REQUEST = 500
const MAXIMUM_RESPONSE_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 5000
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const HTTP_MULTI_STATUS = 207
const ACCEPTED_RESULT_STATUSES = new Set(['accepted', 'duplicate'])

export const DELIVERY_ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  TIMEOUT: 'TIMEOUT',
  NETWORK: 'NETWORK',
  UNREADABLE_RESPONSE: 'UNREADABLE_RESPONSE',
  REJECTED: 'REJECTED'
})

function resolveEndpoint(baseUrl) {
  if (!baseUrl) {
    return null
  }

  const url = new URL(AUDIT_EVENTS_PATH, baseUrl)
  if (url.protocol !== 'https:' && !LOCAL_HOSTS.has(url.hostname)) {
    throw new TypeError(
      'The User Profile Service base URL must use https (http is allowed only for localhost)'
    )
  }
  return url
}

function failure(errorCode) {
  return { acceptedEventIds: [], errorCode }
}

function failureFromError(error) {
  return failure(
    error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? DELIVERY_ERROR_CODES.TIMEOUT
      : DELIVERY_ERROR_CODES.NETWORK
  )
}

/**
 * A `207` names the outcome of each event: `{ results: [{ eventId, status }] }`. Only an event reported
 * `accepted` or `duplicate` (already held by the audit log) is delivered; anything else, or an event the
 * response does not mention, is retried. This shape is this service's reading of the contract (PRD §9.2
 * only says `207` partial) and must be confirmed with the User Profile Service.
 */
function readPartialOutcome(text, sentIds) {
  let results
  try {
    results = JSON.parse(text)?.results
  } catch {
    return failure(DELIVERY_ERROR_CODES.UNREADABLE_RESPONSE)
  }

  if (!Array.isArray(results)) {
    return failure(DELIVERY_ERROR_CODES.UNREADABLE_RESPONSE)
  }

  const acceptedEventIds = results
    .filter(
      (result) =>
        sentIds.has(result?.eventId) &&
        ACCEPTED_RESULT_STATUSES.has(result.status)
    )
    .map((result) => result.eventId)

  return {
    acceptedEventIds,
    errorCode:
      acceptedEventIds.length === sentIds.size
        ? null
        : DELIVERY_ERROR_CODES.REJECTED
  }
}

/**
 * Delivers audit events to the User Profile Service `POST /v1/audit-events` (PRD F-10.4, §9.2) with the
 * service credential. The endpoint is idempotent on `eventId`, so redelivery is always safe.
 *
 * `deliver` never throws: it reports which events were accepted and a coarse `errorCode` for the rest. The
 * credential is only ever placed in the `Authorization` header - never logged or returned.
 *
 * @param {Object} [options]
 * @param {string|null} [options.baseUrl]
 * @param {string|null} [options.token]
 * @param {typeof fetch} [options.fetchFn]
 * @param {number} [options.timeoutMs]
 */
export function createAuditDeliveryClient({
  baseUrl = null,
  token = null,
  fetchFn = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const endpoint = resolveEndpoint(baseUrl)
  const available = Boolean(endpoint && token)

  /**
   * @param {object[]} events at most 500 complete audit events
   * @returns {Promise<{ acceptedEventIds: string[], errorCode: string|null }>}
   */
  async function deliver(events) {
    if (!available) {
      return failure(DELIVERY_ERROR_CODES.NOT_CONFIGURED)
    }
    if (events.length === 0) {
      return { acceptedEventIds: [], errorCode: null }
    }
    if (events.length > MAXIMUM_EVENTS_PER_REQUEST) {
      throw new RangeError('Too many audit events for one request')
    }

    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const eventIds = events.map((event) => event.eventId)

      if (response.status === HTTP_MULTI_STATUS) {
        const text = await readBoundedText(response, MAXIMUM_RESPONSE_BYTES)
        const outcome = readPartialOutcome(text, new Set(eventIds))
        logDebug({
          journey: 'AUDIT',
          entity: 'AUDIT-OUTBOX',
          fn: 'deliver',
          message: 'PARTIAL',
          data: {
            statusCode: response.status,
            sent: eventIds.length,
            accepted: outcome.acceptedEventIds.length,
            errorCode: outcome.errorCode
          }
        })
        return outcome
      }

      if (response.ok) {
        logDebug({
          journey: 'AUDIT',
          entity: 'AUDIT-OUTBOX',
          fn: 'deliver',
          message: 'SUCCESS',
          data: { statusCode: response.status, sent: eventIds.length }
        })
        return { acceptedEventIds: eventIds, errorCode: null }
      }

      logWarn({
        journey: 'AUDIT',
        entity: 'AUDIT-OUTBOX',
        fn: 'deliver',
        message: 'FAILURE',
        data: { statusCode: response.status, sent: eventIds.length }
      })
      return failure(`HTTP_${response.status}`)
    } catch (error) {
      logError({
        journey: 'AUDIT',
        entity: 'AUDIT-OUTBOX',
        fn: 'deliver',
        message: 'FAILURE',
        data: { sent: events.length },
        error
      })
      return failureFromError(error)
    }
  }

  return Object.freeze({ available, deliver })
}
