import { createAuditDeliveryClient } from './audit-delivery-client.js'

const EVENTS = [{ eventId: 'e1' }, { eventId: 'e2' }]

function respond(status, body) {
  return vi.fn().mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body))
  })
}

function clientWith(fetchFn, options = {}) {
  return createAuditDeliveryClient({
    baseUrl: 'https://ups.example.test',
    token: 'secret-token',
    fetchFn,
    ...options
  })
}

describe('#audit-delivery-client', () => {
  test('Should POST the events with the service credential and accept all on 202', async () => {
    const fetchFn = respond(202)

    const result = await clientWith(fetchFn).deliver(EVENTS)

    expect(result).toEqual({ acceptedEventIds: ['e1', 'e2'], errorCode: null })
    const [url, init] = fetchFn.mock.calls[0]
    expect(url.href).toBe('https://ups.example.test/v1/audit-events')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(init.headers.authorization).toBe('Bearer secret-token')
    expect(JSON.parse(init.body)).toEqual({ events: EVENTS })
  })

  test('Should accept only the events a 207 confirms, treating duplicates as accepted', async () => {
    const fetchFn = respond(207, {
      results: [
        { eventId: 'e1', status: 'duplicate' },
        { eventId: 'e2', status: 'rejected' },
        { eventId: 'unknown', status: 'accepted' }
      ]
    })

    expect(await clientWith(fetchFn).deliver(EVENTS)).toEqual({
      acceptedEventIds: ['e1'],
      errorCode: 'REJECTED'
    })
  })

  test('Should accept everything when a 207 confirms every event', async () => {
    const fetchFn = respond(207, {
      results: EVENTS.map(({ eventId }) => ({ eventId, status: 'accepted' }))
    })

    expect(await clientWith(fetchFn).deliver(EVENTS)).toEqual({
      acceptedEventIds: ['e1', 'e2'],
      errorCode: null
    })
  })

  test.each([[{ not: 'results' }], ['{broken']])(
    'Should retry every event on an unreadable 207 body (%j)',
    async (body) => {
      const fetchFn = vi.fn().mockResolvedValue({
        status: 207,
        ok: true,
        headers: new Headers(),
        text: () =>
          Promise.resolve(
            typeof body === 'string' ? body : JSON.stringify(body)
          )
      })

      expect(await clientWith(fetchFn).deliver(EVENTS)).toEqual({
        acceptedEventIds: [],
        errorCode: 'UNREADABLE_RESPONSE'
      })
    }
  )

  test('Should report an HTTP failure without accepting anything', async () => {
    expect(await clientWith(respond(503)).deliver(EVENTS)).toEqual({
      acceptedEventIds: [],
      errorCode: 'HTTP_503'
    })
  })

  test('Should report a timeout and a network failure as coded errors, never throwing', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' })

    expect(
      await clientWith(vi.fn().mockRejectedValue(timeout)).deliver(EVENTS)
    ).toEqual({ acceptedEventIds: [], errorCode: 'TIMEOUT' })
    expect(
      await clientWith(vi.fn().mockRejectedValue(new Error('down'))).deliver(
        EVENTS
      )
    ).toEqual({ acceptedEventIds: [], errorCode: 'NETWORK' })
  })

  test('Should be unavailable, and send nothing, without a base URL or token', async () => {
    const fetchFn = vi.fn()

    const client = createAuditDeliveryClient({
      baseUrl: null,
      token: null,
      fetchFn
    })

    expect(client.available).toBe(false)
    expect(await client.deliver(EVENTS)).toEqual({
      acceptedEventIds: [],
      errorCode: 'NOT_CONFIGURED'
    })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  test('Should refuse a non-https base URL except for localhost', () => {
    expect(() =>
      clientWith(vi.fn(), { baseUrl: 'http://ups.example.test' })
    ).toThrow(/https/)
    expect(
      clientWith(vi.fn(), { baseUrl: 'http://localhost:3000' }).available
    ).toBe(true)
  })

  test('Should send nothing for an empty batch and reject an oversized one', async () => {
    const fetchFn = respond(202)
    const client = clientWith(fetchFn)

    expect(await client.deliver([])).toEqual({
      acceptedEventIds: [],
      errorCode: null
    })
    await expect(
      client.deliver(
        Array.from({ length: 501 }, (_, i) => ({ eventId: `${i}` }))
      )
    ).rejects.toThrow(RangeError)
    expect(fetchFn).not.toHaveBeenCalled()
  })
})
