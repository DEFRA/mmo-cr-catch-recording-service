import {
  describeChannelClientMapProblems,
  resolveRecordChannel
} from './channel-policy.js'

const MAP = {
  'web-client': { permitted: ['web'], default: 'web' },
  'multi-client': { permitted: ['web', 'helpline'], default: 'web' }
}

describe('#resolveRecordChannel', () => {
  test.each([
    [
      'the client default when none is requested',
      'web-client',
      undefined,
      'web'
    ],
    [
      'a requested channel the client may use',
      'multi-client',
      'helpline',
      'helpline'
    ],
    [
      'the app default for an unmapped client',
      'other-client',
      undefined,
      'app'
    ],
    ['the app default for an unknown client id', null, undefined, 'app']
  ])('Should resolve %s', (_name, clientId, requestedChannel, expected) => {
    expect(
      resolveRecordChannel({
        requestedChannel,
        clientId,
        channelClientMap: MAP
      })
    ).toEqual({ ok: true, channel: expected })
  })

  test.each([
    ['a channel the client may not use', 'web-client', 'helpline'],
    ['a privileged channel for an unmapped client', 'other-client', 'helpline'],
    ['a prototype property as the client id', '__proto__', 'web']
  ])('Should reject %s', (_name, clientId, requestedChannel) => {
    expect(
      resolveRecordChannel({
        requestedChannel,
        clientId,
        channelClientMap: MAP
      })
    ).toEqual({ ok: false })
  })
})

describe('#describeChannelClientMapProblems', () => {
  test('Should accept a valid map and an empty map', () => {
    expect(describeChannelClientMapProblems(MAP)).toEqual([])
    expect(describeChannelClientMapProblems({})).toEqual([])
  })

  test.each([
    ['a non-object map', []],
    ['a non-object policy', { c: 'web' }],
    ['an empty permitted list', { c: { permitted: [], default: 'web' } }],
    ['an unknown channel', { c: { permitted: ['fax'], default: 'fax' } }],
    [
      'a default that is not permitted',
      { c: { permitted: ['web'], default: 'app' } }
    ]
  ])('Should report %s', (_name, map) => {
    expect(describeChannelClientMapProblems(map)).not.toHaveLength(0)
  })
})
