import { createLogger } from './logger.js'

function toToken(value) {
  if (typeof value === 'string') {
    return value.replaceAll(/[[\]\r\n]/g, '')
  }
  try {
    return JSON.stringify(value)
  } catch {
    return '[UNSERIALISABLE]'
  }
}

function toList(data) {
  return Array.isArray(data) ? data : [data]
}

/**
 * Builds `[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][data...]`.
 * @param {{journey?: string, reference?: string, entity?: string, fn?: string, message?: string, data?: unknown}} entry
 * @returns {string}
 */
export function formatLogMessage({
  journey,
  reference,
  entity,
  fn,
  message,
  data
}) {
  return [
    journey,
    reference === '' ? undefined : reference,
    entity,
    fn,
    message,
    ...toList(data)
  ]
    .filter((token) => token !== undefined && token !== null)
    .map((token) => `[${toToken(token)}]`)
    .join('')
}

function write(entry, emit) {
  try {
    emit(entry.logger ?? createLogger())
  } catch {
    // logging must never throw
  }
}

export const logInfo = (entry) =>
  write(entry, (l) => l.info(formatLogMessage(entry)))
export const logWarn = (entry) =>
  write(entry, (l) => l.warn(formatLogMessage(entry)))
export const logDebug = (entry) =>
  write(entry, (l) => l.debug(formatLogMessage(entry)))

/** Logs a failure: error code/name and message are appended; the error is kept in `err` (ECS). */
export function logError(entry) {
  write(entry, (l) => {
    const { error } = entry
    const errorTokens = error ? [error.code ?? error.name, error.message] : []
    const message = formatLogMessage({
      ...entry,
      data: [...errorTokens, ...toList(entry.data)]
    })
    l.error({ err: error }, message)
  })
}
