import { createLogger } from './logger.js'
import { maskPii } from './pii-mask.js'

const MAX_CAUSE_DEPTH = 5

function toToken(value) {
  if (typeof value === 'string') {
    return value.replaceAll(/[[\]\r\n]/g, '')
  }
  try {
    return JSON.stringify(value) ?? typeof value
  } catch {
    return 'UNSERIALISABLE'
  }
}

function toList(data) {
  return Array.isArray(data) ? data : [data]
}

function toBracketed(tokens) {
  return tokens
    .filter((token) => token !== undefined && token !== null && token !== '')
    .map((token) => `[${toToken(token)}]`)
    .join('')
}

/**
 * Builds `[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][data...]`. The structure tokens are written exactly as
 * given (they must not contain CDP trigger words, see log-structure.cdp.test.js); the dynamic MESSAGE and data
 * tokens have personal data masked (see pii-mask.js) and are then left to the CDP log pipeline as they are.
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
  const structure = toBracketed([journey, reference, entity, fn])
  const dynamic = toBracketed([message, ...toList(data)])
  return structure + maskPii(dynamic)
}

function defineHidden(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: false,
    writable: true,
    configurable: true
  })
}

/**
 * Returns a copy of an error with personal data masked from its message, stack, `cause` chain and
 * `AggregateError.errors` (MongoDB driver errors included). The prototype is kept, so the logged `error.type` is the
 * real class name. The original error is untouched and is still the one the caller rethrows.
 * @param {unknown} error
 * @param {number} [depth]
 * @returns {unknown}
 */
export function toSafeError(error, depth = 0) {
  if (typeof error === 'string') {
    return maskPii(error)
  }
  if (!(error instanceof Error)) {
    return error
  }
  const safe = Object.create(Object.getPrototypeOf(error))
  defineHidden(safe, 'message', maskPii(String(error.message ?? '')))
  if (typeof error.stack === 'string') {
    defineHidden(safe, 'stack', maskPii(error.stack))
  }
  if (Object.hasOwn(error, 'name')) {
    defineHidden(safe, 'name', error.name)
  }
  if (error.code !== undefined) {
    safe.code = error.code
  }
  if (depth < MAX_CAUSE_DEPTH) {
    copyNestedErrors(error, safe, depth + 1)
  }
  return safe
}

function copyNestedErrors(error, safe, depth) {
  if (error.cause !== undefined) {
    safe.cause = toSafeError(error.cause, depth)
  }
  if (Array.isArray(error.errors)) {
    safe.errors = error.errors.map((inner) => toSafeError(inner, depth))
  }
}

function write(entry, level, emit) {
  try {
    const logger = entry.logger ?? createLogger()
    if (logger.isLevelEnabled?.(level) === false) {
      return
    }
    emit(logger)
  } catch {
    // logging must never throw
  }
}

export const logInfo = (entry) =>
  write(entry, 'info', (l) => l.info(formatLogMessage(entry)))
export const logWarn = (entry) =>
  write(entry, 'warn', (l) => l.warn(formatLogMessage(entry)))
export const logDebug = (entry) =>
  write(entry, 'debug', (l) => l.debug(formatLogMessage(entry)))

function errorTokens(error) {
  if (error === undefined || error === null) {
    return []
  }
  if (error instanceof Error) {
    return [error.code ?? error.name, error.message]
  }
  return [error]
}

/** Logs a failure: the masked error code/name and message are appended, and the masked error is kept in `err` (ECS). */
export function logError(entry) {
  write(entry, 'error', (l) => {
    const error = toSafeError(entry.error)
    const message = formatLogMessage({
      ...entry,
      data: [...errorTokens(error), ...toList(entry.data)]
    })
    if (error === undefined) {
      l.error(message)
    } else {
      l.error({ err: error }, message)
    }
  })
}
