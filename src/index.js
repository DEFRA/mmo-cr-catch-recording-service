import process from 'node:process'

import { createLogger } from '#/common/helpers/logging/logger.js'
import { logError } from '#/common/helpers/logging/trace-log.js'
import { startServer } from '#/common/helpers/start-server.js'

await startServer()

process.on('unhandledRejection', (error) => {
  logError({
    journey: 'SERVICE-LIFECYCLE',
    entity: 'SERVER',
    fn: 'unhandledRejection',
    message: 'FAILURE',
    error,
    logger: createLogger()
  })
  process.exitCode = 1
})
