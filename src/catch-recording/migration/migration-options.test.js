import { parseMigrationOptions } from './migration-options.js'

describe('#parseMigrationOptions', () => {
  test('Should default to a real run in batches of 500', () => {
    expect(parseMigrationOptions([])).toStrictEqual({
      dryRun: false,
      recordId: undefined,
      afterId: undefined,
      batchSize: 500,
      skipSnapshots: false
    })
  })

  test('Should read every supported option', () => {
    expect(
      parseMigrationOptions([
        '--dry-run',
        '--after',
        'rec-9',
        '--batch-size',
        '25',
        '--skip-snapshots'
      ])
    ).toMatchObject({
      dryRun: true,
      afterId: 'rec-9',
      batchSize: 25,
      skipSnapshots: true
    })
    expect(parseMigrationOptions(['--record', 'rec-1']).recordId).toBe('rec-1')
  })

  test.each([
    [['--unknown']],
    [['positional']],
    [['--batch-size', '0']],
    [['--batch-size', '1001']],
    [['--batch-size', 'abc']],
    [['--record', '../etc']],
    [['--after', 'a b']],
    [['--record', 'r1', '--after', 'r0']]
  ])('Should reject %j', (argv) => {
    expect(() => parseMigrationOptions(argv)).toThrow(TypeError)
  })
})
