import { MongoClient } from 'mongodb'
import { LockManager } from 'mongo-locks'

import { ensureCatchRecordIndexes } from '#/catch-recording/persistence/catch-persistence.js'
import { ensureCatchHistoryIndexes } from '#/catch-recording/persistence/catch-history-persistence.js'
import { ensureCatchEntryIndexes } from '#/catch-recording/persistence/catch-entries-collection.js'
import { ensureCatchNoteIndexes } from '#/catch-recording/persistence/catch-notes-collection.js'
import { ensureAuditOutboxIndexes } from '#/catch-recording/persistence/audit-outbox-collection.js'
import { ensureCatchIdempotencyIndexes } from '#/catch-recording/persistence/catch-idempotency-persistence.js'
import { ensureVesselProfileIndexes } from '#/catch-recording/persistence/vessel-profile-persistence.js'

export const mongoDb = {
  plugin: {
    name: 'mongodb',
    version: '1.0.0',
    register: async function (server, options) {
      server.logger.info('Setting up MongoDb')

      const client = await MongoClient.connect(options.mongoUrl, {
        ...options.mongoOptions
      })

      const databaseName = options.databaseName
      const db = client.db(databaseName)
      const locker = new LockManager(db.collection('mongo-locks'))

      await createIndexes(db)

      server.logger.info(`MongoDb connected to ${databaseName}`)

      server.decorate('server', 'mongoClient', client)
      server.decorate('server', 'db', db)
      server.decorate('server', 'locker', locker)
      server.decorate('request', 'db', () => db, { apply: true })
      server.decorate('request', 'locker', () => locker, { apply: true })

      server.events.on('stop', async () => {
        server.logger.info('Closing Mongo client')
        try {
          await client.close(true)
        } catch (e) {
          server.logger.error(e, 'failed to close mongo client')
        }
      })
    }
  }
}

async function createIndexes(db) {
  await db.collection('mongo-locks').createIndex({ id: 1 })

  // Example of how to create a mongodb index. Remove as required
  await db.collection('example-data').createIndex({ id: 1 })

  await ensureCatchRecordIndexes(db)
  await ensureCatchHistoryIndexes(db)
  await ensureCatchEntryIndexes(db)
  await ensureCatchNoteIndexes(db)
  await ensureCatchIdempotencyIndexes(db)
  await ensureVesselProfileIndexes(db)
  await ensureAuditOutboxIndexes(db)
}
