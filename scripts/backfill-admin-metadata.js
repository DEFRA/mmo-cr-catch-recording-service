import { runAdminMetadataBackfill } from '#/catch-recording/migration/admin-metadata-backfill.js'
import {
  buildArtifactStore,
  buildUserLookup,
  buildVesselAdditionsResolver,
  runMigrationScript
} from './lib/runtime.js'

// Options: --dry-run, --record <id>, --after <id> (resume), --batch-size <n>
await runMigrationScript(
  'backfill-admin-metadata',
  ({ db, options, onBatch }) =>
    runAdminMetadataBackfill({
      db,
      artifactStore: buildArtifactStore(),
      userLookup: buildUserLookup(),
      resolveVesselAdditions: buildVesselAdditionsResolver(),
      options,
      onBatch
    })
)
