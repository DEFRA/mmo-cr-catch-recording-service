import hapi from '@hapi/hapi'

describe('#startServer', () => {
  let createServerSpy
  let hapiServerSpy
  let startServerImport
  let createServerImport

  beforeAll(async () => {
    vi.stubEnv('PORT', '3098')
    createServerImport = await import('#/server.js')
    startServerImport = await import('./start-server.js')

    createServerSpy = vi.spyOn(createServerImport, 'createServer')
    hapiServerSpy = vi.spyOn(hapi, 'server')
  })

  afterAll(() => {
    vi.resetAllMocks()
  })

  describe('When server starts', () => {
    test('Should start up server as expected', async () => {
      await startServerImport.startServer()

      expect(createServerSpy).toHaveBeenCalled()
      expect(hapiServerSpy).toHaveBeenCalled()
    })
  })

  describe('When server start fails', () => {
    test('Should log failed startup message', async () => {
      createServerSpy.mockRejectedValueOnce(new Error('Server failed to start'))

      await expect(startServerImport.startServer()).rejects.toThrow(
        'Server failed to start'
      )
    })

    test('Should log a FAILURE and rethrow when the server cannot start', async () => {
      const startError = new Error('Port in use')
      const logger = { error: vi.fn() }
      createServerSpy.mockResolvedValueOnce({
        logger,
        start: vi.fn().mockRejectedValue(startError)
      })

      await expect(startServerImport.startServer()).rejects.toBe(startError)
      expect(logger.error).toHaveBeenCalledWith(
        { err: expect.any(Error) },
        '[SERVICE-LIFECYCLE][SERVER][startServer][FAILURE][Error][Port in use]'
      )
    })
  })
})
