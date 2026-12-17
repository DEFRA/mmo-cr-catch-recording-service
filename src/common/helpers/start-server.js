import { config } from '#/config.js'

import { createServer } from '#/server.js'
import { logError, logInfo } from '#/common/helpers/logging/trace-log.js'

export async function startServer() {
  let server
  try {
    server = await createServer()
    await server.start()
  } catch (error) {
    logError({
      journey: 'SERVICE-LIFECYCLE',
      entity: 'SERVER',
      fn: 'startServer',
      message: 'FAILURE',
      error,
      logger: server?.logger
    })
    throw error
  }

  logInfo({
    journey: 'SERVICE-LIFECYCLE',
    entity: 'SERVER',
    fn: 'startServer',
    message: 'SUCCESS',
    data: { port: config.get('port') },
    logger: server.logger
  })

  return server
}
