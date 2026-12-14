import { parseArgs } from 'node:util'

const DEFAULT_BATCH_SIZE = 500
const MAXIMUM_BATCH_SIZE = 1000
const SAFE_RECORD_ID = /^[0-9a-zA-Z_-]{1,100}$/

/**
 * Parses and validates the command-line options shared by the one-off migration scripts. Never accepts
 * a secret: tokens come from configuration (environment) only.
 *
 * @param {string[]} argv arguments after the script name
 * @returns {{ dryRun: boolean, recordId?: string, afterId?: string, batchSize: number,
 *   skipSnapshots: boolean }}
 * @throws {TypeError} on an unknown or malformed option
 */
export function parseMigrationOptions(argv) {
  let values
  try {
    ;({ values } = parseArgs({
      args: argv,
      options: {
        'dry-run': { type: 'boolean', default: false },
        record: { type: 'string' },
        after: { type: 'string' },
        'batch-size': { type: 'string' },
        'skip-snapshots': { type: 'boolean', default: false }
      },
      strict: true,
      allowPositionals: false
    }))
  } catch (error) {
    throw new TypeError(`Invalid options: ${error.message}`)
  }

  const batchSize =
    values['batch-size'] === undefined
      ? DEFAULT_BATCH_SIZE
      : Number(values['batch-size'])
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > MAXIMUM_BATCH_SIZE
  ) {
    throw new TypeError(
      `"--batch-size" must be an integer between 1 and ${MAXIMUM_BATCH_SIZE}`
    )
  }

  for (const name of ['record', 'after']) {
    if (values[name] !== undefined && !SAFE_RECORD_ID.test(values[name])) {
      throw new TypeError(`"--${name}" must be a safe record identifier`)
    }
  }
  if (values.record !== undefined && values.after !== undefined) {
    throw new TypeError('"--record" and "--after" cannot be combined')
  }

  return {
    dryRun: values['dry-run'],
    recordId: values.record,
    afterId: values.after,
    batchSize,
    skipSnapshots: values['skip-snapshots']
  }
}
