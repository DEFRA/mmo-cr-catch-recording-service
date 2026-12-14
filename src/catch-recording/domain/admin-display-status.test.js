import { deriveAdminDisplayStatus } from './admin-display-status.js'

describe('#deriveAdminDisplayStatus', () => {
  test.each([
    [{ numberOfSubmissions: 0 }, null],
    [{}, null],
    [{ numberOfSubmissions: 1 }, 'received'],
    [{ numberOfSubmissions: 1, lateSubmission: true }, 'late'],
    [{ numberOfSubmissions: 2, lateSubmission: true }, 'amended'],
    [{ numberOfSubmissions: 3 }, 'amended']
  ])('Should derive %j as %s', (record, expected) => {
    expect(deriveAdminDisplayStatus(record)).toBe(expected)
  })
})
