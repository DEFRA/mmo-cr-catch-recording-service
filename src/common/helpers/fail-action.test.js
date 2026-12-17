import { failAction } from './fail-action.js'

describe('#fail-action', () => {
  test('Should throw expected error', () => {
    const mockRequest = {}
    const mockToolkit = {}
    const mockError = Error('Something terrible has happened!')

    expect(() => failAction(mockRequest, mockToolkit, mockError)).toThrow(
      'Something terrible has happened!'
    )
  })

  test('Should log only the error type and issue count, never the rejected input', () => {
    const logger = { warn: vi.fn() }
    const validationError = Object.assign(
      new Error('"email" with value "jane@example.com" fails to match'),
      { name: 'ValidationError', details: [{}, {}] }
    )

    expect(() => failAction({ logger }, {}, validationError)).toThrow(
      validationError
    )
    expect(logger.warn).toHaveBeenCalledWith(
      '[REQUEST-VALIDATION][REQUEST][failAction][FAILURE][{"errorType":"ValidationError","issueCount":2}]'
    )
  })
})
