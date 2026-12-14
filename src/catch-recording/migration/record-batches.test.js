import { recordFailure, safeErrorName } from './record-batches.js'

describe('#record-batches helpers', () => {
  test('Should name an error by code, then name, and never expose its message', () => {
    expect(
      safeErrorName(Object.assign(new Error('secret'), { code: 'E1' }))
    ).toBe('E1')
    expect(safeErrorName(new TypeError('secret'))).toBe('TypeError')
    expect(safeErrorName(undefined)).toBe('Error')
  })

  test('Should bound the reported failures but still count every one', () => {
    const report = { failed: 0, failures: [] }

    for (let i = 0; i < 60; i += 1) {
      recordFailure(report, `r${i}`, new Error('x'))
    }

    expect(report.failed).toBe(60)
    expect(report.failures).toHaveLength(50)
  })
})
