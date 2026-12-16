import { encodeCsvField, neutraliseCell, toCsvLine, toText } from './csv.js'

describe('#csv', () => {
  test.each([
    ['=1+1', "'=1+1"],
    ['+44', "'+44"],
    ['-5', "'-5"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\tcmd', "'\tcmd"],
    ['\rcmd', "'\rcmd"],
    ['plain', 'plain'],
    ['a=b', 'a=b']
  ])('Should neutralise %j to %j', (input, expected) => {
    expect(neutraliseCell(input)).toBe(expected)
  })

  test('Should render null, undefined and numbers without text handling', () => {
    expect(neutraliseCell(null)).toBe('')
    expect(neutraliseCell(undefined)).toBe('')
    expect(neutraliseCell(-3.5)).toBe('-3.5')
    expect(neutraliseCell(0)).toBe('0')
  })

  test.each([
    ['a,b', '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ['line\nbreak', '"line\nbreak"'],
    ['=a,b', '"\'=a,b"'],
    ['ünï ©', 'ünï ©']
  ])('Should quote %j as %j (RFC 4180)', (input, expected) => {
    expect(encodeCsvField(input)).toBe(expected)
  })

  test('Should end each record with CRLF', () => {
    expect(toCsvLine(['a', null, 'b,c', 1])).toBe('a,,"b,c",1\r\n')
  })

  test.each([
    ['text', 'text'],
    [true, 'true'],
    [10n, '10'],
    [Symbol('s'), 'Symbol(s)'],
    [{ a: 1 }, '{"a":1}'],
    [() => 1, '']
  ])('Should convert %s to text explicitly', (value, expected) => {
    expect(toText(value)).toBe(expected)
  })
})
