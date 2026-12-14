import { runPreflight } from '#/catch-recording/migration/preflight.js'
import { buildUserLookup, runMigrationScript } from './lib/runtime.js'

// Read-only pre-checks (PRD Appendix C.6). Writes nothing.
await runMigrationScript('preflight-admin-migration', ({ db }) =>
  runPreflight({ db, userLookup: buildUserLookup() })
)
