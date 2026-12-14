import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { VALIDATION_CODES } from '#/catch-recording/validation/validation-codes.js'

export const MAX_NOTE_LENGTH = 2000

const TAB = 9
const LINE_FEED = 10
const CARRIAGE_RETURN = 13
const LAST_C0_CONTROL = 31
const DELETE = 127

// Control characters other than tab, line feed and carriage return are never legitimate note text
function hasDisallowedControlCharacter(text) {
  return [...text].some((character) => {
    const code = character.codePointAt(0)
    const isControl = code <= LAST_C0_CONTROL || code === DELETE

    return (
      isControl &&
      code !== TAB &&
      code !== LINE_FEED &&
      code !== CARRIAGE_RETURN
    )
  })
}

function invalidNote(code, message) {
  return new ApplicationError({
    category: 'BUSINESS_VALIDATION_FAILURE',
    code: 'NOTE_INVALID',
    message: 'The note is invalid.',
    details: [{ path: 'text', code, message }]
  })
}

/**
 * Validates a staff note (F-7.3): trimmed, 1 to 2,000 characters, plain text. The text is stored inert -
 * never interpreted, never rendered by this service - so no markup is stripped or executed here.
 *
 * @param {unknown} text
 * @returns {string} the trimmed text
 * @throws {ApplicationError} `BUSINESS_VALIDATION_FAILURE` (422) with a `text` issue
 */
export function validateNoteText(text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''

  if (trimmed.length === 0) {
    throw invalidNote(VALIDATION_CODES.REQUIRED, 'Enter a note')
  }
  if ([...trimmed].length > MAX_NOTE_LENGTH) {
    throw invalidNote(
      'TOO_LONG',
      `Note must be ${MAX_NOTE_LENGTH} characters or fewer`
    )
  }
  if (hasDisallowedControlCharacter(trimmed)) {
    throw invalidNote(
      VALIDATION_CODES.INVALID_STRUCTURE,
      'Note must be plain text'
    )
  }

  return trimmed
}
