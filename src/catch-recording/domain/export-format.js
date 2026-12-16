import { neutraliseCell, toText } from './csv.js'
import { channelLabel } from './history-presentation.js'

/**
 * The presentation rules shared by the staff CSV exports (Admin UI Support F-9.2, F-9.3). Pure and
 * framework-neutral; the business timezone is always supplied by the caller.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u
const MONTH_NAMES = Object.freeze([
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
])
const STATUS_LABELS = Object.freeze({
  received: 'Received',
  amended: 'Amended',
  late: 'Late'
})
const NOTES_SEPARATOR = ' | '
const MEASUREMENTS_SEPARATOR = '; '

function formatCalendarParts({ day, month, year }) {
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`
}

function zonedParts(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value])
  )

  return {
    day: Number(parts.day),
    month: Number(parts.month),
    year: Number(parts.year),
    time: `${parts.hour}:${parts.minute}`
  }
}

/**
 * A date-only value (a trip date) is formatted as written; a timestamp is read in the business timezone.
 *
 * @param {unknown} value `YYYY-MM-DD` or an ISO-8601 timestamp
 * @param {string} timeZone IANA timezone
 * @returns {string} `d MMMM yyyy`, or an empty string when the value is absent or not a date
 */
export function formatExportDate(value, timeZone) {
  if (typeof value !== 'string') {
    return ''
  }
  if (DATE_ONLY.test(value)) {
    const [year, month, day] = value.split('-').map(Number)
    return formatCalendarParts({ day, month, year })
  }

  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? ''
    : formatCalendarParts(zonedParts(date, timeZone))
}

/**
 * @param {unknown} value an ISO-8601 timestamp
 * @param {string} timeZone IANA timezone
 * @returns {string} `d MMMM yyyy, HH:mm`, or an empty string when the value is not a timestamp
 */
export function formatExportDateTime(value, timeZone) {
  const date = new Date(typeof value === 'string' ? value : Number.NaN)
  if (Number.isNaN(date.getTime())) {
    return ''
  }

  const parts = zonedParts(date, timeZone)
  return `${formatCalendarParts(parts)}, ${parts.time}`
}

/**
 * @param {Date} date
 * @param {string} timeZone IANA timezone
 * @returns {string} the calendar date in that timezone as `yyyy-mm-dd`
 */
export function formatIsoBusinessDate(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date)
}

/** @param {unknown} value */
export function formatYesNo(value) {
  if (typeof value !== 'boolean') {
    return ''
  }

  return value ? 'Yes' : 'No'
}

/** @param {unknown} displayStatus an admin display status */
export function formatStatus(displayStatus) {
  return STATUS_LABELS[displayStatus] ?? ''
}

/** @param {unknown} channel a stored channel */
export function formatChannel(channel) {
  return channelLabel(channel) ?? ''
}

/**
 * @param {ReadonlyArray<{ label?: string|null, value?: unknown, unit?: string|null }>} measurements
 * @returns {string} `{label}: {value} {unit}` items joined by `; `
 */
export function formatGearMeasurements(measurements) {
  return (measurements ?? [])
    .map((measurement) =>
      `${measurement.label ?? ''}: ${toText(measurement.value ?? '')} ${measurement.unit ?? ''}`.trimEnd()
    )
    .join(MEASUREMENTS_SEPARATOR)
}

/**
 * @param {ReadonlyArray<{ createdAt: string, text: string, author: { displayName: string|null, id: string } }>} notes
 *   oldest first
 * @param {string} timeZone IANA timezone
 * @returns {string} each note as `{d MMMM yyyy, HH:mm} ({author}): {text}`, joined by ` | `; a note's own
 *   text is neutralised so a note beginning with a formula trigger is exported as `'=...`
 */
export function formatNotes(notes, timeZone) {
  return notes
    .map(
      (note) =>
        `${formatExportDateTime(note.createdAt, timeZone)} (${note.author.displayName ?? note.author.id}): ${neutraliseCell(note.text)}`
    )
    .join(NOTES_SEPARATOR)
}
