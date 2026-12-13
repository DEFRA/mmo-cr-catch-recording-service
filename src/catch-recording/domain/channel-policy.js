/**
 * Channel policy for Admin UI Support F-2.3. The `channel` a record is created through is client-supplied
 * and therefore untrusted: it is only accepted when the calling client registration is permitted to use
 * it, according to the configured `CHANNEL_CLIENT_MAP`. Pure functions only - no framework or I/O.
 */

export const CHANNELS = Object.freeze({
  WEB: 'web',
  APP: 'app',
  HELPLINE: 'helpline',
  AUTOMATED: 'automated'
})

export const CHANNEL_VALUES = Object.freeze(Object.values(CHANNELS))

/** Applied to a client registration that is not in the configured map. */
export const UNMAPPED_CLIENT_POLICY = Object.freeze({
  permitted: Object.freeze([CHANNELS.APP]),
  default: CHANNELS.APP
})

export const MAXIMUM_CLIENT_ID_LENGTH = 128

const isChannel = (value) => CHANNEL_VALUES.includes(value)

/**
 * Validates the configured client-to-channel map and returns every problem found.
 *
 * @param {unknown} channelClientMap
 * @returns {string[]} human-readable problems (empty when the map is valid)
 */
export function describeChannelClientMapProblems(channelClientMap) {
  if (
    channelClientMap === null ||
    typeof channelClientMap !== 'object' ||
    Array.isArray(channelClientMap)
  ) {
    return ['channelClientMap must be an object']
  }

  const problems = []
  for (const [clientId, policy] of Object.entries(channelClientMap)) {
    if (clientId.length === 0 || clientId.length > MAXIMUM_CLIENT_ID_LENGTH) {
      problems.push('channelClientMap contains an invalid client id')
      continue
    }
    problems.push(...describePolicyProblems(clientId, policy))
  }

  return problems
}

function describePolicyProblems(clientId, policy) {
  const path = `channelClientMap["${clientId}"]`
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) {
    return [`${path} must be an object`]
  }

  const { permitted, default: defaultChannel } = policy
  if (
    !Array.isArray(permitted) ||
    permitted.length === 0 ||
    !permitted.every(isChannel)
  ) {
    return [
      `${path}.permitted must be a non-empty array of ${CHANNEL_VALUES.join('|')}`
    ]
  }

  return permitted.includes(defaultChannel)
    ? []
    : [`${path}.default must be one of its permitted channels`]
}

/**
 * Resolves the channel for a new record.
 *
 * @param {Object} input
 * @param {string|undefined|null} input.requestedChannel the optional, untrusted `channel` of the request
 * @param {string|null|undefined} input.clientId the validated client registration id, when known
 * @param {Record<string, { permitted: string[], default: string }>} input.channelClientMap
 * @returns {{ ok: true, channel: string } | { ok: false }}
 */
export function resolveRecordChannel({
  requestedChannel,
  clientId,
  channelClientMap
}) {
  const policy =
    (typeof clientId === 'string' &&
      Object.hasOwn(channelClientMap ?? {}, clientId) &&
      channelClientMap[clientId]) ||
    UNMAPPED_CLIENT_POLICY

  if (requestedChannel === undefined || requestedChannel === null) {
    return { ok: true, channel: policy.default }
  }

  return policy.permitted.includes(requestedChannel)
    ? { ok: true, channel: requestedChannel }
    : { ok: false }
}
