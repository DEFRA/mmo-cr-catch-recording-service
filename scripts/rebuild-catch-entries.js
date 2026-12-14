import { runCatchEntriesRebuild } from '#/catch-recording/migration/catch-entries-rebuild.js'
import { buildArtifactStore, runMigrationScript } from './lib/runtime.js'

// Options: --dry-run, --record <id>, --after <id> (resume), --batch-size <n>
await runMigrationScript('rebuild-catch-entries', ({ db, options, onBatch }) =>
  runCatchEntriesRebuild({
    db,
    artifactStore: buildArtifactStore(),
    options,
    onBatch
  })
)
