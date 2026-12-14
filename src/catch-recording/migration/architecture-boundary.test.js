import { readFileSync, readdirSync } from 'node:fs'

const MIGRATION_DIR = new URL('./', import.meta.url)

const SOURCE_FILES = readdirSync(MIGRATION_DIR).filter(
  (name) => name.endsWith('.js') && !name.endsWith('.test.js')
)

describe('#architecture-boundary (migration)', () => {
  test('Should contain the migration modules', () => {
    expect(SOURCE_FILES).toContain('admin-metadata-backfill.js')
    expect(SOURCE_FILES).toContain('reconciliation.js')
  })

  test.each(SOURCE_FILES)(
    '%s should not import Hapi, Boom, Joi, the mongodb driver, or the config',
    (fileName) => {
      const source = readFileSync(new URL(fileName, MIGRATION_DIR), 'utf8')

      expect(source).not.toMatch(/from\s+['"]@hapi\/hapi['"]/)
      expect(source).not.toMatch(/from\s+['"]@hapi\/boom['"]/)
      expect(source).not.toMatch(/from\s+['"]joi['"]/)
      expect(source).not.toMatch(/from\s+['"]mongodb['"]/)
      // Configuration and credentials are injected by the thin scripts, never read here
      expect(source).not.toMatch(/#\/config\.js/)
      expect(source).not.toMatch(/process\.env/)
    }
  )

  test.each(SOURCE_FILES)(
    '%s should not log, so a credential can never be printed',
    (fileName) => {
      const source = readFileSync(new URL(fileName, MIGRATION_DIR), 'utf8')

      expect(source).not.toMatch(/console\./)
    }
  )
})
