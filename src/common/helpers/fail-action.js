import { createLogger } from './logging/logger.js'
import { logWarn } from './logging/trace-log.js'

const logger = createLogger()

export function failAction(_request, _h, error) {
  // Only the error type and detail count are logged: the Joi message can echo caller-supplied input.
  logWarn({
    journey: 'REQUEST-VALIDATION',
    entity: 'REQUEST',
    fn: 'failAction',
    message: 'FAILURE',
    data: { errorType: error?.name, issueCount: error?.details?.length },
    logger
  })
  throw error
}
