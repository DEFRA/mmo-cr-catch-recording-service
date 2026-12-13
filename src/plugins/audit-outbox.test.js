import Hapi from '@hapi/hapi'

import { auditOutbox } from './audit-outbox.js'
import {
  configureAuditOutbox,
  isAuditOutboxEnabled
} from '#/catch-recording/persistence/audit-outbox-persistence.js'

const AUDIT = {
  outboxEnabled: true,
  relayPollIntervalMs: 20,
  relayBatchSize: 10,
  relayRequestTimeoutMs: 100,
  relayBackoffBaseMs: 10,
  relayBackoffMaxMs: 100,
  alertOldestPendingMinutes: 15
}

async function buildServer({ audit, userProfile, fetchFn }) {
  const server = Hapi.server()
  const logs = { info: [], warn: [] }
  server.decorate('server', 'logger', {
    info: (message) => logs.info.push(message),
    warn: (message) => logs.warn.push(message),
    error: vi.fn()
  })
  const lock = { free: vi.fn().mockResolvedValue(undefined) }
  const locker = { lock: vi.fn().mockResolvedValue(lock) }
  const collection = {
    find: () => ({
      sort: () => ({ limit: () => ({ toArray: async () => [] }) })
    }),
    countDocuments: async () => 0,
    findOne: async () => null
  }
  server.decorate('server', 'db', { collection: () => collection })
  server.decorate('server', 'locker', locker)
  await server.register({
    plugin: auditOutbox,
    options: { audit, userProfile, fetchFn }
  })
  await server.initialize()
  return { server, logs, locker }
}

describe('#audit-outbox plugin', () => {
  afterEach(() => {
    configureAuditOutbox({ enabled: false })
  })

  test('Should stay disabled, write nothing and run no relay by default', async () => {
    const { server, logs, locker } = await buildServer({
      audit: { ...AUDIT, outboxEnabled: false },
      userProfile: { baseUrl: null, serviceToken: null }
    })

    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(isAuditOutboxEnabled()).toBe(false)
    expect(locker.lock).not.toHaveBeenCalled()
    expect(logs.info[0]).toMatch(/disabled/)
    await server.stop({ timeout: 0 })
  })

  test('Should warn that delivery is off, yet still run the monitoring cycle, without credentials', async () => {
    const fetchFn = vi.fn()
    const { server, logs, locker } = await buildServer({
      audit: AUDIT,
      userProfile: { baseUrl: null, serviceToken: null },
      fetchFn
    })

    await vi.waitFor(() => expect(locker.lock).toHaveBeenCalled())

    expect(isAuditOutboxEnabled()).toBe(true)
    expect(logs.warn[0]).toMatch(/none are delivered/)
    expect(fetchFn).not.toHaveBeenCalled()
    await server.stop({ timeout: 0 })
  })

  test('Should stop the relay timer when the server stops', async () => {
    const { server, locker } = await buildServer({
      audit: AUDIT,
      userProfile: { baseUrl: 'https://ups.example.test', serviceToken: 't' },
      fetchFn: vi.fn()
    })
    await vi.waitFor(() => expect(locker.lock).toHaveBeenCalled())

    await server.stop({ timeout: 0 })
    const calls = locker.lock.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 80))

    expect(locker.lock.mock.calls.length).toBe(calls)
  })
})
