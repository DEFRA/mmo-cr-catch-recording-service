import {
  formatChannel,
  formatExportDate,
  formatExportDateTime,
  formatGearMeasurements,
  formatIsoBusinessDate,
  formatNotes,
  formatStatus,
  formatYesNo
} from './export-format.js'

const LONDON = 'Europe/London'

describe('#export-format', () => {
  test('Should format a date-only trip date as written', () => {
    expect(formatExportDate('2026-10-05', LONDON)).toBe('5 October 2026')
  })

  test('Should read a timestamp in the business timezone, including daylight saving', () => {
    expect(formatExportDate('2026-07-01T23:30:00Z', LONDON)).toBe('2 July 2026')
    expect(formatExportDate('2026-01-01T23:30:00Z', LONDON)).toBe(
      '1 January 2026'
    )
    expect(formatExportDateTime('2026-07-01T23:30:00Z', LONDON)).toBe(
      '2 July 2026, 00:30'
    )
    expect(formatExportDateTime('2026-01-15T09:05:00Z', LONDON)).toBe(
      '15 January 2026, 09:05'
    )
  })

  test.each([undefined, null, 42, 'not a date', ''])(
    'Should write an empty cell for the non-date %j',
    (value) => {
      expect(formatExportDate(value, LONDON)).toBe('')
      expect(formatExportDateTime(value, LONDON)).toBe('')
    }
  )

  test('Should write the business date for the filename', () => {
    expect(
      formatIsoBusinessDate(new Date('2026-07-01T23:30:00Z'), LONDON)
    ).toBe('2026-07-02')
  })

  test('Should write Yes and No, and nothing for an unknown boolean', () => {
    expect(formatYesNo(true)).toBe('Yes')
    expect(formatYesNo(false)).toBe('No')
    expect(formatYesNo(null)).toBe('')
  })

  test('Should label statuses and channels', () => {
    expect(formatStatus('received')).toBe('Received')
    expect(formatStatus('amended')).toBe('Amended')
    expect(formatStatus('late')).toBe('Late')
    expect(formatStatus(null)).toBe('')
    expect(formatChannel('web')).toBe('Web')
    expect(formatChannel('automated')).toBe('Automated service')
    expect(formatChannel(undefined)).toBe('')
  })

  test('Should join gear measurements as label: value unit', () => {
    expect(
      formatGearMeasurements([
        { label: 'Mesh size', value: 80, unit: 'mm' },
        { label: 'Count', value: 3, unit: null }
      ])
    ).toBe('Mesh size: 80 mm; Count: 3')
    expect(formatGearMeasurements(undefined)).toBe('')
  })

  test('Should join notes with an author, falling back to the id, and neutralise a leading formula', () => {
    expect(
      formatNotes(
        [
          {
            createdAt: '2026-10-06T09:00:00Z',
            text: '=cmd',
            author: { id: 's-1', displayName: 'Sam' }
          },
          {
            createdAt: '2026-10-07T09:00:00Z',
            text: 'ok',
            author: { id: 's-2', displayName: null }
          }
        ],
        LONDON
      )
    ).toBe(
      "6 October 2026, 10:00 (Sam): '=cmd | 7 October 2026, 10:00 (s-2): ok"
    )
  })
})
