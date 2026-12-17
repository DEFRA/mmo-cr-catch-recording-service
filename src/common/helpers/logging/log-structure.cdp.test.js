import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { cdpObfuscate } from './__fixtures__/cdp-message-patterns.js'
import { formatLogMessage } from './trace-log.js'

// The log structure `[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION]` must reach OpenSearch exactly as written. CDP's
// message patterns only match forwards, so dynamic MESSAGE/data can never mask it; only a CDP trigger word inside a
// structure token can (user/USER/username, name/Name/NAME, address, street, postcode, pass/password). These tests
// guard the literal tokens used in code; dynamic MESSAGE/data are expected to go through CDP as they are.

function findSrcDir() {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (basename(dir) !== 'src') {
    dir = dirname(dir)
  }
  return dir
}

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === '__fixtures__' ? [] : sourceFiles(path)
    }
    return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')
      ? [path]
      : []
  })
}

const LOGGING_CALL =
  /trace-log|logInfo|logWarn|logDebug|logError|authLog|tracedCall/
const TOKEN_LITERALS = [
  /\b(?:journey|entity|fn)\s*:\s*'([^']+)'/g,
  /\bconst\s+(?:LOG_\w+|FN\w*|\w*JOURNEY\w*|\w*ENTITY\w*)\s*=\s*'([^']+)'/g,
  /\bauthLog\(\s*'\w+'\s*,\s*[^,]+,\s*'([^']+)'/g
]
const TELEMETRY_TRIPLE = /\blog:\s*\[([^\]]+)\]/g

function structureTokens() {
  const srcDir = findSrcDir()
  const tokens = new Map()
  const add = (token, file) => tokens.set(token, relative(srcDir, file))
  for (const file of sourceFiles(srcDir)) {
    const source = readFileSync(file, 'utf8')
    if (!LOGGING_CALL.test(source)) {
      continue
    }
    for (const pattern of TOKEN_LITERALS) {
      for (const [, token] of source.matchAll(pattern)) {
        add(token, file)
      }
    }
    for (const [, triple] of source.matchAll(TELEMETRY_TRIPLE)) {
      for (const [, token] of triple.matchAll(/'([^']+)'/g)) {
        add(token, file)
      }
    }
  }
  return [...tokens]
}

const HOSTILE_DYNAMIC =
  'user=jsmith name Jane Doe passw0rd1 Address 1 High Street postcode SW1A 1AA jane@example.com'

describe('#log structure (CDP)', () => {
  const tokens = structureTokens()

  test('finds the structure tokens used in code', () => {
    expect(tokens.length).toBeGreaterThan(0)
  })

  test.each(tokens)('%s (%s) is never masked by CDP', (token) => {
    const line = `[${token}][next]`

    expect(cdpObfuscate(line)).toBe(line)
  })

  test.each([
    'GBR-ABC123-161226-101500',
    'GBR-C12345-010126-000001',
    '5f1c9a7e-0d3b-4c1e-9a2f-6b7c8d9e0f1a'
  ])('reference %s is never masked by CDP', (reference) => {
    const line = `[J][${reference}][E][f]`

    expect(cdpObfuscate(line)).toBe(line)
  })

  test('dynamic MESSAGE and data cannot mask the structure', () => {
    const prefix =
      '[CATCH-SUBMISSION][GBR-ABC123-161226-101500][CATCH-RECORD][submitCatchRecord]'
    const line = formatLogMessage({
      journey: 'CATCH-SUBMISSION',
      reference: 'GBR-ABC123-161226-101500',
      entity: 'CATCH-RECORD',
      fn: 'submitCatchRecord',
      message: HOSTILE_DYNAMIC,
      data: { username: 'jsmith' }
    })

    expect(cdpObfuscate(line).startsWith(prefix)).toBe(true)
  })
})
