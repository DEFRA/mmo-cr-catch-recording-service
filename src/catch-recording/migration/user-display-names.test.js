import { createUserDisplayNameLookup } from './user-display-names.js'

const respond = (body, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }))

describe('#createUserDisplayNameLookup', () => {
  test('Should be unavailable, and resolve nothing, without a base URL or token', async () => {
    const fetchFn = vi.fn()

    for (const options of [
      {},
      { baseUrl: 'https://users.test.invalid' },
      { token: 'secret' }
    ]) {
      const lookup = createUserDisplayNameLookup({ ...options, fetchFn })
      expect(lookup.available).toBe(false)
      expect(await lookup.lookup(['u1'])).toStrictEqual({
        names: new Map(),
        failedRequests: 0
      })
    }
    expect(fetchFn).not.toHaveBeenCalled()
  })

  test('Should refuse a non-https base URL except for localhost', () => {
    expect(() =>
      createUserDisplayNameLookup({ baseUrl: 'http://users.test.invalid' })
    ).toThrow(TypeError)
    expect(
      createUserDisplayNameLookup({
        baseUrl: 'http://localhost:3010',
        token: 't'
      }).available
    ).toBe(true)
  })

  test('Should send the credential only as a bearer header and resolve display names', async () => {
    const fetchFn = vi.fn(() =>
      respond({
        items: [
          { id: 'u1', displayName: ' Ada Lovelace ' },
          { id: 'u2', displayName: '' },
          { id: 'not-requested', displayName: 'Other' },
          { id: 5, displayName: 'Bad' }
        ]
      })
    )
    const lookup = createUserDisplayNameLookup({
      baseUrl: 'https://users.test.invalid',
      token: 'service-secret',
      fetchFn
    })

    const result = await lookup.lookup(['u1', 'u2', 'u1'])

    expect(result.names).toStrictEqual(new Map([['u1', 'Ada Lovelace']]))
    const [url, init] = fetchFn.mock.calls[0]
    expect(url.pathname).toBe('/v1/users')
    expect(url.searchParams.get('ids')).toBe('u1,u2')
    expect(url.href).not.toContain('service-secret')
    expect(init.headers.authorization).toBe('Bearer service-secret')
    expect(init.redirect).toBe('error')
  })

  test('Should batch at most 100 ids per call', async () => {
    const fetchFn = vi.fn(() => respond({ items: [] }))
    const lookup = createUserDisplayNameLookup({
      baseUrl: 'https://users.test.invalid',
      token: 't',
      fetchFn
    })

    await lookup.lookup(Array.from({ length: 250 }, (_, i) => `u${i}`))

    expect(fetchFn).toHaveBeenCalledTimes(3)
    expect(
      fetchFn.mock.calls[0][0].searchParams.get('ids').split(',')
    ).toHaveLength(100)
  })

  test('Should count a failed or malformed request and carry on without a name', async () => {
    const fetchFn = vi
      .fn()
      .mockImplementationOnce(() => respond({}, 503))
      .mockImplementationOnce(() => Promise.reject(new Error('boom')))
      .mockImplementationOnce(() => respond('not an object'))
    const lookup = createUserDisplayNameLookup({
      baseUrl: 'https://users.test.invalid',
      token: 't',
      fetchFn
    })

    const result = await lookup.lookup(
      Array.from({ length: 250 }, (_, i) => `u${i}`)
    )

    expect(result).toStrictEqual({ names: new Map(), failedRequests: 2 })
  })
})
