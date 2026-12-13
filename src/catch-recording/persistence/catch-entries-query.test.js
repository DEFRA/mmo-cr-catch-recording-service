import {
  buildCatchEntryFilter,
  buildCatchEntrySort,
  parseCatchEntrySort
} from './catch-entries-query.js'

describe('#catch-entries-query', () => {
  describe('buildCatchEntryFilter', () => {
    test('Should match every entry when no criterion is given', () => {
      expect(buildCatchEntryFilter({})).toStrictEqual({})
    })

    test('Should build range and $in clauses from values only', () => {
      const filter = buildCatchEntryFilter({
        tripEndFrom: '2026-10-01',
        weightMax: 10,
        speciesCodes: ['SCR'],
        recordIds: ['r1']
      })

      expect(filter).toStrictEqual({
        $and: [
          { tripEndDate: { $gte: '2026-10-01' } },
          { weightKg: { $lte: 10 } },
          { recordId: { $in: ['r1'] } },
          { 'species.faoCode': { $in: ['SCR'] } }
        ]
      })
    })

    test('Should match a port against the departure or the return port', () => {
      expect(buildCatchEntryFilter({ portCodes: ['HAS'] })).toStrictEqual({
        $and: [
          {
            $or: [
              { 'departurePort.code': { $in: ['HAS'] } },
              { 'returnPort.code': { $in: ['HAS'] } }
            ]
          }
        ]
      })
    })

    test('Should keep an empty resolved list as an empty $in so nothing matches', () => {
      expect(buildCatchEntryFilter({ gearIds: [] })).toStrictEqual({
        $and: [{ 'gear.id': { $in: [] } }]
      })
    })
  })

  describe('sort', () => {
    test('Should default to the newest trip first with ties walked backwards on one index', () => {
      expect(buildCatchEntrySort()).toStrictEqual({
        tripEndDate: -1,
        reference: 1,
        gearSequence: 1,
        'species.name': 1,
        _id: 1
      })
    })

    test('Should flip every tie direction for an ascending trip end date', () => {
      expect(buildCatchEntrySort('tripEndDate')).toStrictEqual({
        tripEndDate: 1,
        reference: -1,
        gearSequence: -1,
        'species.name': -1,
        _id: -1
      })
    })

    test('Should sort by a mapped field and never repeat it as a tie-breaker', () => {
      expect(buildCatchEntrySort('-species')).toStrictEqual({
        'species.name': -1,
        reference: 1,
        gearSequence: 1,
        _id: 1
      })
    })

    test('Should reject an unsupported sort', () => {
      expect(parseCatchEntrySort('$where')).toBeNull()
      expect(() => buildCatchEntrySort('$where')).toThrow(TypeError)
    })
  })
})
