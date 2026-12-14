import { omitAdminMetadata } from './admin-metadata-fields.js'

describe('#omitAdminMetadata', () => {
  test('Should remove admin-only root and vessel fields without mutating the input', () => {
    const record = {
      id: 'r-1',
      channel: 'web',
      createdBySnapshot: { userId: 'u' },
      submissions: [],
      vessel: {
        id: 'v-1',
        nameSnapshot: 'Vessel',
        administrationSnapshot: 'England',
        adminPortSnapshot: null
      }
    }
    const before = structuredClone(record)

    expect(omitAdminMetadata(record)).toEqual({
      id: 'r-1',
      vessel: { id: 'v-1', nameSnapshot: 'Vessel' }
    })
    expect(record).toEqual(before)
  })
})
