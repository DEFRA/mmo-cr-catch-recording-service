import { health } from '#/routes/health.js'
import { example } from '#/routes/example.js'
import { catchRecords } from '#/routes/catch-records.js'
import { vesselProfiles } from '#/routes/vessel-profiles.js'
import { adminCatchRecords } from '#/routes/admin-catch-records.js'
import { adminCatchEntries } from '#/routes/admin-catch-entries.js'
import { adminExports } from '#/routes/admin-exports.js'
import { config } from '#/config.js'
import { openapi } from '#/routes/openapi.js'

export const router = {
  plugin: {
    name: 'router',
    register: (server, _options) => {
      server.route(
        [health]
          .concat(example)
          .concat(catchRecords)
          .concat(vesselProfiles)
          .concat(
            config.get('adminRoutes.enabled')
              ? [...adminCatchRecords, ...adminCatchEntries, ...adminExports]
              : []
          )
          .concat(openapi)
      )
    }
  }
}
