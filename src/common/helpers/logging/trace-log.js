import { createLogger } from './logger.js'
import { redactEmails, toCdpSafe } from './cdp-safe.js'

const MONGO_ERROR_REDACTED = 'MongoDB error (details redacted)'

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
 * Builds `[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][data...]`, made safe from CDP obfuscation (see cdp-safe.js).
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
  return toCdpSafe(
    [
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
  )
}

/**
 * MongoDB driver messages (e.g. E11000 duplicate key) embed the offending values, so only the name and code are
 * kept; any other error has email addresses redacted from its message and stack.
 */
export function toSafeError(error) {
  if (!(error instanceof Error)) {
    return error
  }
  if (String(error.name).startsWith('Mongo')) {
    return Object.assign(new Error(MONGO_ERROR_REDACTED), {
      name: error.name,
      code: error.code
    })
  }
  const message = redactEmails(error.message)
  const stack = error.stack && redactEmails(error.stack)
  if (message === error.message && stack === error.stack) {
    return error
  }
  return Object.assign(new Error(message), {
    name: error.name,
    code: error.code,
    stack
  })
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
    const error = toSafeError(entry.error)
    const errorTokens = error ? [error.code ?? error.name, error.message] : []
    const message = formatLogMessage({
      ...entry,
      data: [...errorTokens, ...toList(entry.data)]
    })
    l.error({ err: error }, message)
  })
}
