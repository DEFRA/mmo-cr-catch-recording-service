import {
  ADMIN_SEARCH_FIELD_NAMES,
  buildAdminSearchFields,
  buildContainsPredicate,
  buildTrigrams,
  normaliseSearchText
} from './admin-search-text.js'

describe('#admin-search-text', () => {
  describe('normaliseSearchText', () => {
    test.each([
      ['GBR-AB12-250101-000001', 'gbrab12250101000001'],
      ['  St.  Ives   Boat ', 'st ives boat'],
      ["O'Brien (II)", 'obrien ii'],
      ['Ñandú', 'ñandú']
    ])('Should normalise %j to %j', (input, expected) => {
      expect(normaliseSearchText(input)).toBe(expected)
    })

    test.each([undefined, null, 5, {}])(
      'Should return an empty string for %j',
      (value) => {
        expect(normaliseSearchText(value)).toBe('')
      }
    )
  })

  describe('buildTrigrams', () => {
    test('Should return distinct 3-character grams, spaces included', () => {
      expect(buildTrigrams('aaaa b')).toEqual(['aaa', 'aa ', 'a b'])
    })

    test('Should return no grams for text shorter than three characters', () => {
      expect(buildTrigrams('ab')).toEqual([])
    })
  })

  describe('buildAdminSearchFields', () => {
    const fields = buildAdminSearchFields({
      catchRecordReference: 'GBR-AB12-250101-000001',
      vessel: {
        nameSnapshot: 'Quatro',
        externalMarkSnapshot: 'PH-123',
        rssSnapshot: 'C20123',
        adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
      },
      createdBySnapshot: { displayName: 'Alex Fisher' }
    })

    test('Should combine reference, vessel and creator into the general field', () => {
      expect(fields.searchText).toBe(
        'gbrab12250101000001|quatro|ph123|c20123|alex fisher'
      )
      expect(fields.searchTrigrams).toContain('qua')
      expect(fields.searchTrigrams).toContain('ale')
    })

    test('Should build the vessel, creator and admin port fields separately', () => {
      expect(fields.vesselSearchText).toBe('quatro|ph123|c20123')
      expect(fields.creatorSearchText).toBe('alex fisher')
      expect(fields.adminPortSearchText).toBe('plymouth|ply')
      expect(fields.adminPortSearchTrigrams).toEqual(
        expect.arrayContaining(['ply', 'lym'])
      )
    })

    test('Should not create grams across two fields', () => {
      expect(fields.vesselSearchTrigrams).not.toContain('ro|')
      expect(fields.vesselSearchTrigrams).not.toContain('ro ')
    })

    test('Should tolerate missing vessel and creator data', () => {
      const empty = buildAdminSearchFields({
        catchRecordReference: 'GBR-A-000000-000000'
      })

      expect(empty.vesselSearchText).toBe('')
      expect(empty.creatorSearchTrigrams).toEqual([])
      expect(empty.searchText).toBe('gbra000000000000')
    })

    test('Should list every persisted field name', () => {
      expect(ADMIN_SEARCH_FIELD_NAMES).toEqual(Object.keys(fields))
    })
  })

  describe('buildContainsPredicate', () => {
    test('Should use the trigram index plus a confirming regex for a term of three or more characters', () => {
      expect(buildContainsPredicate('search', 'Quatro')).toEqual({
        searchTrigrams: { $all: ['qua', 'uat', 'atr', 'tro'] },
        searchText: { $regex: 'quatro' }
      })
    })

    test('Should use only the regex for a one or two character term', () => {
      expect(buildContainsPredicate('vesselSearch', 'ab')).toEqual({
        vesselSearchText: { $regex: 'ab' }
      })
    })

    test('Should return null for a term that normalises to nothing', () => {
      expect(buildContainsPredicate('search', '-.*')).toBeNull()
    })
  })
})
