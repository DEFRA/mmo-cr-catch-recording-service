import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import { searchAdminCatchEntries } from './admin-catch-entries.js'
import { resetVocabularyCache } from './admin-catch-entry-vocabulary.js'
import {
  findSubmittedRecordIdsForSearch,
  listCatchEntryVocabulary,
  searchCatchEntries
} from '#/catch-recording/persistence/catch-entries-persistence.js'

vi.mock('#/catch-recording/persistence/catch-entries-persistence.js', () => ({
  findSubmittedRecordIdsForSearch: vi.fn(),
  listCatchEntryVocabulary: vi.fn(),
  searchCatchEntries: vi.fn()
}))

const db = {}
const paging = { page: 1, pageSize: 10, sort: '-tripEndDate' }
const search = (query) =>
  searchAdminCatchEntries({
    db,
    query: { ...paging, ...query },
    facetCacheTtlSeconds: 300
  })

describe('#admin-catch-entries', () => {
  beforeEach(() => {
    resetVocabularyCache()
    searchCatchEntries.mockResolvedValue({ rows: [], totalItems: 0 })
  })

  test('Should answer FILTER_TOO_BROAD when a vessel or s term matches too many records', async () => {
    findSubmittedRecordIdsForSearch.mockResolvedValue({
      recordIds: [],
      tooBroad: true
    })

    const failure = await search({ vessel: 'boat' }).catch((error) => error)

    expect(failure).toBeInstanceOf(ApplicationError)
    expect(failure.code).toBe('FILTER_TOO_BROAD')
    expect(searchCatchEntries).not.toHaveBeenCalled()
  })

  test('Should answer FILTER_TOO_BROAD when a vocabulary filter resolves to too many values', async () => {
    listCatchEntryVocabulary.mockResolvedValue(
      Array.from({ length: 5001 }, (_, index) => ({
        key: `K${index}`,
        name: 'Common name'
      }))
    )

    const failure = await search({ species: 'common' }).catch((error) => error)

    expect(failure.code).toBe('FILTER_TOO_BROAD')
  })

  test('Should cache a vocabulary for the configured time', async () => {
    listCatchEntryVocabulary.mockResolvedValue([
      { key: 'SCR', name: 'Scallops' }
    ])

    await search({ species: 'scr' })
    await search({ species: 'scall' })

    expect(listCatchEntryVocabulary).toHaveBeenCalledTimes(1)
    expect(searchCatchEntries).toHaveBeenCalledWith(db, {
      criteria: expect.objectContaining({ speciesCodes: ['SCR'] }),
      sort: '-tripEndDate',
      page: 1,
      pageSize: 10
    })
  })

  test('Should not query entries when the record text filter resolves to no records', async () => {
    findSubmittedRecordIdsForSearch.mockResolvedValue({
      recordIds: [],
      tooBroad: false
    })

    const result = await search({ s: 'nothing here' })

    expect(result.totalItems).toBe(0)
    expect(searchCatchEntries).not.toHaveBeenCalled()
  })

  test('Should union the departure and return port vocabularies for the port filter', async () => {
    listCatchEntryVocabulary.mockImplementation(async (_db, { vocabulary }) =>
      vocabulary === 'departurePort'
        ? [{ key: 'HAS', name: 'Hastings' }]
        : [
            { key: 'HAS', name: null },
            { key: 'DOV', name: 'Hastings Road' }
          ]
    )

    await search({ port: 'hastings' })

    expect(
      searchCatchEntries.mock.calls[0][1].criteria.portCodes.sort()
    ).toStrictEqual(['DOV', 'HAS'])
  })
})
