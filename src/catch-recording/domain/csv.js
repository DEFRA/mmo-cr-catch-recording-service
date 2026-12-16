/**
 * RFC 4180 CSV encoding with spreadsheet formula-injection protection (Admin UI Support F-9.3, F-9.4).
 * Pure and framework-neutral.
 */

export const CSV_LINE_BREAK = '\r\n'

const FORMULA_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r'])
const MUST_QUOTE = /[",\r\n]/u

/**
 * Explicit text conversion. Primitives keep their `String()` form; any other value (never produced by
 * the export builders) is JSON-encoded rather than rendered as `[object Object]`.
 *
 * @param {unknown} value a non-nullish value
 * @returns {string} the value's text
 */
export function toText(value) {
  switch (typeof value) {
    case 'string':
      return value
    case 'number':
    case 'boolean':
    case 'bigint':
    case 'symbol':
      return String(value)
    default:
      return JSON.stringify(value) ?? ''
  }
}

/**
 * A text cell starting with a formula trigger is prefixed with `'` so a spreadsheet shows it as text
 * instead of evaluating it. Numbers are formatted by this service and are never negative, so only text is
 * affected.
 *
 * @param {unknown} value
 * @returns {string} the safe, unquoted cell text (`null` and `undefined` are empty)
 */
export function neutraliseCell(value) {
  if (value === null || value === undefined) {
    return ''
  }
  if (typeof value === 'number') {
    return String(value)
  }

  const text = toText(value)
  return FORMULA_PREFIXES.has(text.charAt(0)) ? `'${text}` : text
}

/**
 * @param {unknown} value
 * @returns {string} one RFC 4180 field: quoted when it holds a quote, comma or line break
 */
export function encodeCsvField(value) {
  const text = neutraliseCell(value)

  return MUST_QUOTE.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/**
 * @param {ReadonlyArray<unknown>} cells
 * @returns {string} one CSV record, CRLF terminated
 */
export function toCsvLine(cells) {
  return cells.map(encodeCsvField).join(',') + CSV_LINE_BREAK
}
