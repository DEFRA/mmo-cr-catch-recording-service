import { MongoClient } from 'mongodb'

import { config } from '#/config.js'
import { createS3CatchArtifactStore } from '#/catch-recording/artifact/s3-artifact-store.js'
import { createReferenceDataClient } from '#/catch-recording/reference-data/reference-data-client.js'
import { createVesselAdditionsResolver } from '#/catch-recording/migration/admin-metadata-backfill.js'
import { createUserDisplayNameLookup } from '#/catch-recording/migration/user-display-names.js'
import { parseMigrationOptions } from '#/catch-recording/migration/migration-options.js'

/**
 * Thin CLI wrapper shared by the one-off migration scripts. All logic lives (and is tested) under
 * `src/catch-recording/migration/`; this only parses options, connects with the same configuration the
 * service uses, prints the JSON report and sets the exit code. No credential is ever printed.
 *
 * @param {string} name script name used in the report
 * @param {(context: object) => Promise<object>} run
 */
export async function runMigrationScript(name, run) {
  let client
  try {
    const options = parseMigrationOptions(process.argv.slice(2))
    const mongo = config.get('mongo')
    client = await MongoClient.connect(mongo.mongoUrl, {
      ...mongo.mongoOptions
    })

    const report = await run({
      db: client.db(mongo.databaseName),
      options,
      onBatch: (progress) =>
        process.stderr.write(
          `${name}: scanned ${progress.scanned}, last _id ${progress.lastId}\n`
        )
    })

    process.stdout.write(
      `${JSON.stringify({ script: name, ...report }, null, 2)}\n`
    )
    process.exitCode = report.failed > 0 || report.result === 'Failed' ? 1 : 0
  } catch (error) {
    // Only option-validation messages are printed; any other failure is reported by name only
    const detail = error instanceof TypeError ? `: ${error.message}` : ''
    process.stderr.write(`${name} failed (${error.name})${detail}\n`)
    process.exitCode = 1
  } finally {
    await client?.close()
  }
}

export function buildArtifactStore() {
  return createS3CatchArtifactStore(config.get('catchArtifacts'))
}

export function buildUserLookup() {
  return createUserDisplayNameLookup({
    baseUrl: config.get('authorization.userProfileBaseUrl'),
    token: config.get('authorization.userProfileServiceToken'),
    timeoutMs: config.get('authorization.userProfileRequestTimeoutMs')
  })
}

/** Reference Data is only reachable with the operator-supplied token; without it vessel additions stay null. */
export function buildVesselAdditionsResolver() {
  const baseUrl = config.get('referenceData.baseUrl')
  const token = config.get('migration.referenceDataBearerToken')
  const client =
    baseUrl && token
      ? createReferenceDataClient({
          baseUrl,
          authorizationHeader: `Bearer ${token}`,
          timeoutMs: config.get('referenceData.timeoutMs'),
          retryCount: config.get('referenceData.retryCount'),
          retryDelayMs: config.get('referenceData.retryDelayMs'),
          tracingHeader: config.get('tracing.header')
        })
      : null

  return createVesselAdditionsResolver(client)
}
