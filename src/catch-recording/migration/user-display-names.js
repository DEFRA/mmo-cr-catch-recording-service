import { readBoundedText } from '#/common/helpers/http/read-bounded-text.js'

const MAXIMUM_IDS_PER_REQUEST = 100
const MAXIMUM_RESPONSE_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 2000
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const MAXIMUM_DISPLAY_NAME_LENGTH = 200

function resolveEndpoint(baseUrl) {
  if (!baseUrl) {
    return null
  }

  const url = new URL('/v1/users', baseUrl)
  if (url.protocol !== 'https:' && !LOCAL_HOSTS.has(url.hostname)) {
    throw new TypeError(
      'The User Profile Service base URL must use https (http is allowed only for localhost)'
    )
  }
  return url
}

function readItems(body) {
  const items = Array.isArray(body?.items) ? body.items : []
  return items.filter(
    (item) =>
      typeof item?.id === 'string' &&
      typeof item.displayName === 'string' &&
      item.displayName.trim().length > 0
  )
}

function collectDisplayNames(items, requestedIds, names) {
  for (const item of items.filter(({ id }) => requestedIds.includes(id))) {
    names.set(
      item.id,
      item.displayName.trim().slice(0, MAXIMUM_DISPLAY_NAME_LENGTH)
    )
  }
}

async function fetchChunk({ endpoint, token, fetchFn, timeoutMs, ids }) {
  const url = new URL(endpoint)
  url.searchParams.set('ids', ids.join(','))

  const response = await fetchFn(url, {
    method: 'GET',
    redirect: 'error',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${token}`
    },
    signal: AbortSignal.timeout(timeoutMs)
  })

  if (!response.ok) {
    throw new Error(`User Profile Service responded ${response.status}`)
  }

  return JSON.parse(await readBoundedText(response, MAXIMUM_RESPONSE_BYTES))
}

/**
 * The User Profile Service user-snapshot lookup used only by the metadata back-fill (PRD §9.2):
 * `GET /v1/users?ids=a,b,c` (at most 100 per call) with the service credential.
 *
 * It never throws for a missing credential, an unavailable service or a malformed response: the
 * affected users simply get no display name (`null`) and the failure is counted. The credential is only
 * ever placed in the `Authorization` header - never logged, reported or stored.
 *
 * @param {Object} [options]
 * @param {string|null} [options.baseUrl]
 * @param {string|null} [options.token]
 * @param {typeof fetch} [options.fetchFn]
 * @param {number} [options.timeoutMs]
 */
export function createUserDisplayNameLookup({
  baseUrl = null,
  token = null,
  fetchFn = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const endpoint = resolveEndpoint(baseUrl)
  const available = Boolean(endpoint && token)

  /**
   * @param {string[]} userIds
   * @returns {Promise<{ names: Map<string, string>, failedRequests: number }>}
   */
  async function lookup(userIds) {
    const names = new Map()
    let failedRequests = 0
    if (!available) {
      return { names, failedRequests }
    }

    const unique = [...new Set(userIds)]
    for (let i = 0; i < unique.length; i += MAXIMUM_IDS_PER_REQUEST) {
      const ids = unique.slice(i, i + MAXIMUM_IDS_PER_REQUEST)
      try {
        const body = await fetchChunk({
          endpoint,
          token,
          fetchFn,
          timeoutMs,
          ids
        })
        collectDisplayNames(readItems(body), ids, names)
      } catch {
        failedRequests += 1
      }
    }

    return { names, failedRequests }
  }

  return Object.freeze({ available, lookup })
}
