import { runReconciliation } from '#/catch-recording/migration/reconciliation.js'
import { buildArtifactStore, runMigrationScript } from './lib/runtime.js'

// Read-only reconciliation (PRD Appendix C.4). Option: --skip-snapshots skips the entry-count check.
await runMigrationScript('reconcile-admin-migration', ({ db, options }) =>
  runReconciliation({
    db,
    artifactStore: buildArtifactStore(),
    batchSize: options.batchSize,
    skipSnapshots: options.skipSnapshots
  })
)
