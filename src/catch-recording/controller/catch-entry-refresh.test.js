import { refreshCatchEntries } from './catch-entry-refresh.js'
import { syncCatchEntriesForRecord } from '#/catch-recording/persistence/catch-entries-persistence.js'

vi.mock('#/catch-recording/persistence/catch-entries-persistence.js', () => ({
  syncCatchEntriesForRecord: vi.fn()
}))

describe('#catch-entry-refresh', () => {
  const input = {
    db: {},
    recordId: 'rec-1',
    reference: 'GBR-A-051026-000001',
    snapshot: { gears: [] }
  }

  test('Should build and sync the entries and report success', async () => {
    syncCatchEntriesForRecord.mockResolvedValue({ written: 0, removed: 0 })

    await expect(refreshCatchEntries(input)).resolves.toBe(true)
    expect(syncCatchEntriesForRecord).toHaveBeenCalledWith(input.db, {
      recordId: 'rec-1',
      entries: []
    })
  })

  test('Should log the record id and not throw when the refresh fails', async () => {
    const failure = new Error('write failed')
    syncCatchEntriesForRecord.mockRejectedValue(failure)
    const logger = { error: vi.fn() }

    await expect(refreshCatchEntries({ ...input, logger })).resolves.toBe(false)
    expect(logger.error).toHaveBeenCalledWith(
      { err: failure, catchRecordId: 'rec-1' },
      expect.stringContaining('refresh failed')
    )
  })

  test('Should not need a logger', async () => {
    syncCatchEntriesForRecord.mockRejectedValue(new Error('boom'))

    await expect(refreshCatchEntries(input)).resolves.toBe(false)
  })
})
