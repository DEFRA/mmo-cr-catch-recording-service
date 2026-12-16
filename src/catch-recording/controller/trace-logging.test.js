import { vi } from 'vitest'

import { abandonDraftCatchRecord } from './abandon-draft-catch-record.js'
import { retrieveCatchRecord } from './retrieve-catch-record.js'
import { listCatchRecords } from './list-catch-records.js'
import { getAdminCatchRecordHistory } from './admin-catch-record-history.js'
import { searchAdminCatchRecords } from './admin-catch-records.js'
import { exportAdminCatchEntries } from './admin-catch-exports.js'
import {
  logDebug,
  logError,
  logInfo
} from '#/common/helpers/logging/trace-log.js'

vi.mock('#/common/helpers/logging/trace-log.js', () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn()
}))

const authenticationContext = { userId: 'user-1' }

describe('#controller traceable logging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('abandon logs FAILURE and rethrows the same error', async () => {
    const failure = await abandonDraftCatchRecord({
      db: {},
      authenticationContext,
      catchRecordId: 'rec-1',
      expectedVersion: 'not-a-number'
    }).catch((error) => error)

    expect(failure).toBeInstanceOf(Error)
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({
        journey: 'DRAFT-ABANDON',
        reference: 'rec-1',
        fn: 'abandonDraftCatchRecord',
        message: 'FAILURE',
        error: failure
      })
    )
    expect(logInfo).not.toHaveBeenCalled()
  })

  test.each([
    [
      'retrieveCatchRecord',
      () =>
        retrieveCatchRecord({
          db: null,
          authenticationContext,
          catchRecordId: 'rec-1'
        })
    ],
    [
      'listCatchRecords',
      () => listCatchRecords({ db: null, authenticationContext, limit: 5 })
    ],
    [
      'getAdminCatchRecordHistory',
      () =>
        getAdminCatchRecordHistory({
          db: null,
          reference: 'GBR-1',
          page: 1,
          pageSize: 5
        })
    ],
    [
      'searchAdminCatchRecords',
      () =>
        searchAdminCatchRecords({ db: null, query: { page: 1, pageSize: 5 } })
    ],
    [
      'exportAdminCatchEntries',
      () =>
        exportAdminCatchEntries({
          db: null,
          query: { page: 1, pageSize: 5 },
          maxRows: 5
        })
    ]
  ])('%s logs FAILURE and rethrows when persistence fails', async (fn, run) => {
    const failure = await run().then(
      () => undefined,
      (error) => error
    )

    expect(failure).toBeDefined()
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ fn, message: 'FAILURE', error: failure })
    )
    expect(logDebug).not.toHaveBeenCalled()
  })
})
