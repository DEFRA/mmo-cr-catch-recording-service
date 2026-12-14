import { validateAdminMetadataConfig } from './validate-admin-metadata-config.js'

const VALID_MAP = { 'client-1': { permitted: ['web'], default: 'web' } }

describe('#validateAdminMetadataConfig', () => {
  test('Should accept a valid map when admin routes are enabled', () => {
    expect(() =>
      validateAdminMetadataConfig({
        channelClientMap: VALID_MAP,
        adminRoutes: { enabled: true }
      })
    ).not.toThrow()
  })

  test('Should accept an empty map when admin routes are disabled', () => {
    expect(() =>
      validateAdminMetadataConfig({
        channelClientMap: {},
        adminRoutes: { enabled: false }
      })
    ).not.toThrow()
  })

  test('Should reject an empty map when admin routes are enabled', () => {
    expect(() =>
      validateAdminMetadataConfig({
        channelClientMap: {},
        adminRoutes: { enabled: true }
      })
    ).toThrow(/must not be empty/)
  })

  test('Should reject an invalid map', () => {
    expect(() =>
      validateAdminMetadataConfig({
        channelClientMap: { c: { permitted: ['fax'], default: 'fax' } },
        adminRoutes: { enabled: false }
      })
    ).toThrow(/Invalid channel configuration/)
  })
})
