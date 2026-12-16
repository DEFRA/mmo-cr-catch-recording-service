import { describe, expect, test, vi } from 'vitest'

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn()
}))
vi.mock('./logger.js', () => ({ createLogger: () => mockLogger }))

const { formatLogMessage, logInfo, logWarn, logDebug, logError } =
  await import('./trace-log.js')

const base = {
  journey: 'J',
  reference: 'R',
  entity: 'E',
  fn: 'f',
  message: 'M'
}

describe('formatLogMessage', () => {
  test('orders tokens', () => {
    expect(formatLogMessage(base)).toBe('[J][R][E][f][M]')
  })

  test('omits reference when undefined', () => {
    expect(formatLogMessage({ ...base, reference: undefined })).toBe(
      '[J][E][f][M]'
    )
  })

  test('omits reference when null', () => {
    expect(formatLogMessage({ ...base, reference: null })).toBe('[J][E][f][M]')
  })

  test('omits reference when empty string', () => {
    expect(formatLogMessage({ ...base, reference: '' })).toBe('[J][E][f][M]')
  })

  test('strips brackets and newlines', () => {
    expect(formatLogMessage({ ...base, message: 'a[b]\r\nc' })).toBe(
      '[J][R][E][f][abc]'
    )
  })

  test('serialises object data', () => {
    expect(formatLogMessage({ ...base, data: { a: 1 } })).toBe(
      '[J][R][E][f][M][{"a":1}]'
    )
  })

  test('treats array data as extra tokens', () => {
    expect(formatLogMessage({ ...base, data: ['x', { a: 1 }] })).toBe(
      '[J][R][E][f][M][x][{"a":1}]'
    )
  })

  test('handles circular data', () => {
    const c = {}
    c.c = c
    expect(formatLogMessage({ ...base, data: c })).toBe(
      '[J][R][E][f][M][[UNSERIALISABLE]]'
    )
  })

  test('skips null and undefined tokens', () => {
    expect(
      formatLogMessage({ ...base, entity: null, data: [undefined, 'x'] })
    ).toBe('[J][R][f][M][x]')
  })
})

describe('log functions', () => {
  test.each([
    ['info', logInfo],
    ['warn', logWarn],
    ['debug', logDebug]
  ])('%s writes the formatted message', (level, fn) => {
    fn(base)
    expect(mockLogger[level]).toHaveBeenCalledWith('[J][R][E][f][M]')
  })

  test('logError appends error code and message and keeps err', () => {
    const error = Object.assign(new Error('boom'), { code: 'E1' })
    logError({ ...base, message: 'FAILURE', error, data: 'x' })
    expect(mockLogger.error).toHaveBeenCalledWith(
      { err: error },
      '[J][R][E][f][FAILURE][E1][boom][x]'
    )
  })

  test('logError falls back to error name', () => {
    const error = new TypeError('bad')
    logError({ ...base, error })
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      { err: error },
      '[J][R][E][f][M][TypeError][bad]'
    )
  })

  test('logError works without an error', () => {
    logError({ ...base, data: ['a'] })
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      { err: undefined },
      '[J][R][E][f][M][a]'
    )
  })

  test('uses a custom logger', () => {
    const logger = { info: vi.fn() }
    logInfo({ ...base, logger })
    expect(logger.info).toHaveBeenCalledWith('[J][R][E][f][M]')
  })

  test('never throws when the logger throws', () => {
    const logger = {
      info: () => {
        throw new Error('x')
      }
    }
    expect(() => logInfo({ ...base, logger })).not.toThrow()
  })
})
