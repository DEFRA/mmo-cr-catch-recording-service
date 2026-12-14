import { runHistorySequenceBackfill } from '#/catch-recording/migration/history-sequence-backfill.js'
import { runMigrationScript } from './lib/runtime.js'

// Options: --dry-run, --record <id>, --after <id> (resume), --batch-size <n>
await runMigrationScript(
  'backfill-history-sequence',
  ({ db, options, onBatch }) =>
    runHistorySequenceBackfill({ db, options, onBatch })
)
