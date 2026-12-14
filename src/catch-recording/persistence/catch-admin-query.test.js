import {
  buildAdminSearchFilter,
  buildAdminSort,
  hasStructuredFilter,
  parseAdminSort
} from './catch-admin-query.js'

describe('#catch-admin-query', () => {
  describe('buildAdminSearchFilter', () => {
    test('Should always restrict to records submitted at least once', () => {
      expect(buildAdminSearchFilter({})).toEqual({
        $and: [{ numberOfSubmissions: { $gte: 1 } }]
      })
    })

    test('Should AND every structured filter', () => {
      const { $and } = buildAdminSearchFilter({
        tripEndFrom: '2026-01-01',
        tripEndTo: '2026-02-01',
        vesselId: 'v-1',
        createdByUserId: 'u-1',
        channel: ['app', 'helpline']
      })

      expect($and).toEqual([
        { numberOfSubmissions: { $gte: 1 } },
        { 'trip.dateEnded': { $gte: '2026-01-01', $lte: '2026-02-01' } },
        { 'vessel.id': 'v-1' },
        { 'createdBySnapshot.userId': 'u-1' },
        { channel: { $in: ['app', 'helpline'] } }
      ])
    })

    test('Should translate statuses to plain field predicates without $expr', () => {
      const { $and } = buildAdminSearchFilter({
        status: ['amended', 'late', 'received']
      })

      expect($and[1]).toEqual({
        $or: [
          { numberOfSubmissions: { $gt: 1 } },
          { numberOfSubmissions: 1, lateSubmission: true },
          { numberOfSubmissions: 1, lateSubmission: { $ne: true } }
        ]
      })
      expect(JSON.stringify($and)).not.toContain('$expr')
    })

    test('Should OR a status label into free text', () => {
      const { $and } = buildAdminSearchFilter({ s: 'amend' })

      expect($and[1].$or).toHaveLength(2)
      expect($and[1].$or[0]).toHaveProperty('searchTrigrams')
      expect($and[1].$or[1]).toEqual({ numberOfSubmissions: { $gt: 1 } })
    })

    test('Should keep free text as a plain predicate when no status label matches', () => {
      const { $and } = buildAdminSearchFilter({ s: 'quatro' })

      expect($and[1]).toHaveProperty('searchTrigrams')
      expect($and[1]).not.toHaveProperty('$or')
    })

    test('Should AND the contains filters for vessel, creator and admin port', () => {
      const { $and } = buildAdminSearchFilter({
        vessel: 'hawk',
        createdBy: 'jo',
        adminPort: 'newlyn'
      })

      expect($and[1]).toHaveProperty('vesselSearchText')
      expect($and[2]).toHaveProperty('creatorSearchText')
      expect($and[3]).toHaveProperty('adminPortSearchTrigrams')
    })

    test('Should never let a caller value become an operator', () => {
      expect(() => buildAdminSearchFilter({ vesselId: { $ne: null } })).toThrow(
        TypeError
      )
      expect(() =>
        buildAdminSearchFilter({ createdByUserId: { $gt: '' } })
      ).toThrow(TypeError)
      expect(() => buildAdminSearchFilter({ channel: [{ $ne: 'x' }] })).toThrow(
        TypeError
      )
      expect(() => buildAdminSearchFilter({ status: ['unknown'] })).toThrow(
        TypeError
      )
    })
  })

  describe('hasStructuredFilter', () => {
    test.each([
      [{ tripEndFrom: '2026-01-01' }, true],
      [{ tripEndTo: '2026-01-01' }, true],
      [{ vesselId: 'v' }, true],
      [{ createdByUserId: 'u' }, true],
      [{ channel: ['app'] }, true],
      [{ status: ['late'] }, true],
      [{ s: 'ab', channel: [] }, false],
      [{}, false]
    ])('Should classify %j as %s', (criteria, expected) => {
      expect(hasStructuredFilter(criteria)).toBe(expected)
    })
  })

  describe('sort', () => {
    test('Should default to trip end date descending with a reference tie-break', () => {
      expect(buildAdminSort()).toEqual({
        'trip.dateEnded': -1,
        catchRecordReference: 1
      })
    })

    test('Should reverse the whole ordering for a leading minus', () => {
      expect(buildAdminSort('-tripEndDate')).toEqual({
        'trip.dateEnded': 1,
        catchRecordReference: -1
      })
      expect(buildAdminSort('reference')).toEqual({ catchRecordReference: 1 })
      expect(buildAdminSort('-reference')).toEqual({ catchRecordReference: -1 })
      expect(buildAdminSort('createdAt')).toEqual({
        createdAt: -1,
        catchRecordReference: 1
      })
      expect(buildAdminSort('vesselName')).toEqual({
        'vessel.nameSnapshot': 1,
        catchRecordReference: 1
      })
    })

    test('Should reject an unsupported sort', () => {
      expect(parseAdminSort('owner')).toBeNull()
      expect(() => buildAdminSort('$where')).toThrow(TypeError)
    })
  })
})
