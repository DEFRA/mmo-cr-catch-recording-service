import { describeChannelClientMapProblems } from '#/catch-recording/domain/channel-policy.js'

/**
 * Startup validation for the Admin UI Support record-metadata settings (F-2.3 and F-2.6). Throws one
 * error listing every problem, so a misconfiguration fails at start-up rather than at first use.
 *
 * @param {{ channelClientMap: unknown, adminRoutes: { enabled: boolean } }} settings
 */
export function validateAdminMetadataConfig({ channelClientMap, adminRoutes }) {
  const errors = describeChannelClientMapProblems(channelClientMap)

  if (
    adminRoutes.enabled &&
    errors.length === 0 &&
    Object.keys(channelClientMap).length === 0
  ) {
    errors.push(
      'channelClientMap (CHANNEL_CLIENT_MAP) must not be empty when ADMIN_ROUTES_ENABLED is true'
    )
  }

  if (errors.length > 0) {
    throw new Error(`Invalid channel configuration: ${errors.join('; ')}`)
  }
}
