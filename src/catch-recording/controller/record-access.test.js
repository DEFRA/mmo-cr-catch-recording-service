import { vi } from 'vitest'

import { ACTOR_KINDS } from '#/catch-recording/domain/record-metadata.js'
import { findCatchRecordById } from '#/catch-recording/persistence/catch-persistence.js'
import { logError, logWarn } from '#/common/helpers/logging/trace-log.js'
import { resolveRecordAccess } from './record-access.js'

vi.mock('#/common/helpers/logging/trace-log.js', () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn()
}))
vi.mock('#/catch-recording/persistence/catch-persistence.js', () => ({
  findCatchRecordById: vi.fn()
}))

const staff = { kind: ACTOR_KINDS.STAFF, userId: 'staff-1' }

describe('#resolveRecordAccess failure logging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('Should log an expected ApplicationError as DENIED with only its code, and rethrow it', async () => {
    findCatchRecordById.mockResolvedValue(null)

    const failure = await resolveRecordAccess({
      db: {},
      authenticationContext: staff,
      catchRecordId: 'rec-1'
    }).catch((error) => error)

    expect(failure.code).toBeDefined()
    expect(logWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: 'rec-1',
        message: 'DENIED',
        data: { code: failure.code }
      })
    )
    expect(logError).not.toHaveBeenCalled()
  })

  test('Should log an unexpected failure with logError and rethrow it', async () => {
    const boom = new Error('boom')
    findCatchRecordById.mockRejectedValue(boom)

    await expect(
      resolveRecordAccess({
        db: {},
        authenticationContext: staff,
        catchRecordId: 'rec-1'
      })
    ).rejects.toBe(boom)

    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'FAILURE', error: boom })
    )
    expect(logWarn).not.toHaveBeenCalled()
  })
})
