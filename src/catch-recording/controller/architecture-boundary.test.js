import { readFileSync } from 'node:fs'

const FRAMEWORK_NEUTRAL_FILES = [
  'list-catch-records.js',
  'retrieve-catch-record.js',
  'replace-catch-record.js',
  'catch-record-history.js',
  'submit-catch-record.js',
  'list-submission-artifacts.js',
  'retrieve-submission-artifact.js',
  'start-catch-record-edit.js',
  'vessel-profile-access.js',
  'vessel-favourites.js',
  'vessel-skippers.js',
  'admin-catch-records.js',
  'admin-catch-record-view.js',
  'admin-catch-record-submissions.js',
  'admin-catch-record-history.js',
  'admin-catch-entries.js',
  'admin-catch-entry-vocabulary.js',
  'admin-search-guards.js',
  'catch-entry-builder.js',
  'catch-entry-refresh.js'
]

describe('#architecture-boundary (controller authentication)', () => {
  test.each(FRAMEWORK_NEUTRAL_FILES)(
    '%s should not import Hapi, Boom, or MongoDB',
    (fileName) => {
      const source = readFileSync(
        new URL(`./${fileName}`, import.meta.url),
        'utf8'
      )

      expect(source).not.toMatch(/from\s+['"]@hapi\/hapi['"]/)
      expect(source).not.toMatch(/from\s+['"]@hapi\/boom['"]/)
      expect(source).not.toMatch(/from\s+['"]mongodb['"]/)
    }
  )
})
