import { afterAll, beforeAll } from 'vitest'
import { setup, teardown } from 'vitest-mongodb'

beforeAll(async () => {
  // Setup mongo mock
  await setup({
    binary: {
      version: 'latest'
    },
    serverOptions: {},
    autoStart: false
  })
  process.env.MONGO_URI = globalThis.__MONGO_URI__
  // Config may already be loaded via a static import chain (e.g. the logging utility), so it
  // would hold the default Mongo URI; point it at the in-memory server explicitly.
  const { config } = await import('#/config.js')
  config.set('mongo.mongoUrl', globalThis.__MONGO_URI__)
})

afterAll(async () => {
  await teardown()
})
