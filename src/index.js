import process from 'node:process'

import { logError } from '#/common/helpers/logging/trace-log.js'
import { startServer } from '#/common/helpers/start-server.js'

process.on('unhandledRejection', (error) => {
  logError({
    journey: 'SERVICE-LIFECYCLE',
    entity: 'SERVER',
    fn: 'unhandledRejection',
    message: 'FAILURE',
    error
  })
  process.exitCode = 1
})

await startServer()
