import { MAX_NOTE_LENGTH, validateNoteText } from './note-text.js'

describe('#note-text', () => {
  test('Should trim and keep tabs and line breaks', () => {
    expect(validateNoteText('  a\tb\r\nc  ')).toBe('a\tb\r\nc')
  })

  test('Should count characters rather than UTF-16 units', () => {
    expect(validateNoteText('🐟'.repeat(MAX_NOTE_LENGTH))).toHaveLength(
      MAX_NOTE_LENGTH * 2
    )
    expect(() => validateNoteText('🐟'.repeat(MAX_NOTE_LENGTH + 1))).toThrow(
      'The note is invalid.'
    )
  })

  test.each(['\u007f', '\u0001', 'a\u001fb'])(
    'Should reject the control character in %j',
    (text) => {
      expect(() => validateNoteText(text)).toThrow('The note is invalid.')
    }
  )
})
