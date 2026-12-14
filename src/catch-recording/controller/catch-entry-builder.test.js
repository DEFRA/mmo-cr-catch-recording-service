import { buildCatchEntries, buildCatchEntryId } from './catch-entry-builder.js'

const snapshot = {
  numberOfSubmissions: 2,
  lateSubmission: true,
  channel: 'app',
  receivedAt: '2026-10-06T10:00:00Z',
  createdAt: '2026-10-01T10:00:00Z',
  amendment: { reason: 'Weight corrected' },
  createdBySnapshot: {
    userId: 'u1',
    displayName: 'Alex',
    vesselRole: 'master'
  },
  vessel: {
    id: 'v1',
    nameSnapshot: 'Quatro',
    externalMarkSnapshot: 'PH123',
    rssSnapshot: 'RSS1',
    adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
  },
  trip: {
    dateStarted: '2026-10-01',
    dateEnded: '2026-10-05',
    departurePort: { id: 'p1', codeSnapshot: 'PLY', nameSnapshot: 'Plymouth' },
    returnPort: null
  },
  gears: [
    {
      gear: { id: 'g1', nameSnapshot: 'Dredge' },
      characteristics: [],
      statisticalArea: { codeSnapshot: '27.7.e' },
      speciesCaught: [
        {
          id: 's1',
          nameSnapshot: 'Scallops',
          faoCodeSnapshot: 'SCR',
          weightAboveMinimumKg: 10,
          weightBelowMinimumKg: 0.5,
          weightLegallyDiscardedKg: null
        },
        {
          id: 's2',
          nameSnapshot: 'Cod',
          faoCodeSnapshot: 'COD',
          weightAboveMinimumKg: null,
          weightBelowMinimumKg: null,
          weightLegallyDiscardedKg: null
        }
      ]
    },
    { gear: { id: 'g2', nameSnapshot: 'Trawl' }, speciesCaught: [] }
  ]
}

describe('#catch-entry-builder', () => {
  const entries = buildCatchEntries({
    recordId: 'rec-1',
    reference: 'GBR-A-051026-000001',
    snapshot
  })

  test('Should build one entry per gear and catch and none for a gear without catches', () => {
    expect(entries.map((e) => e._id)).toStrictEqual(['rec-1:1:1', 'rec-1:1:2'])
    expect(
      buildCatchEntryId({ recordId: 'r', gearSequence: 2, catchSequence: 3 })
    ).toBe('r:2:3')
  })

  test('Should map the F-3.3 weights, summing only recorded values', () => {
    expect(entries[0]).toMatchObject({
      weightKg: 10.5,
      retainedWeightKg: 10,
      belowMinimumSizeKg: 0.5,
      discardedKg: null
    })
    expect(entries[1].weightKg).toBeNull()
  })

  test('Should denormalise the trip, vessel, creator and amendment facts', () => {
    expect(entries[0]).toMatchObject({
      recordId: 'rec-1',
      reference: 'GBR-A-051026-000001',
      tripEndDate: '2026-10-05',
      departureDate: '2026-10-01',
      departurePort: { code: 'PLY', name: 'Plymouth' },
      returnPort: null,
      vessel: { id: 'v1', name: 'Quatro', pln: 'PH123', rssNumber: 'RSS1' },
      adminPort: { code: 'PLY', name: 'Plymouth' },
      species: { name: 'Scallops', faoCode: 'SCR' },
      gear: { id: 'g1', name: 'Dredge' },
      statisticalRectangle: '27.7.e',
      createdBy: { userId: 'u1', displayName: 'Alex', vesselRole: 'master' },
      numberOfSubmissions: 2,
      lateSubmission: true,
      amendmentReason: 'Weight corrected'
    })
  })

  test('Should tolerate an old snapshot with no gears or admin metadata', () => {
    expect(
      buildCatchEntries({ recordId: 'r', reference: 'x', snapshot: {} })
    ).toStrictEqual([])
  })

  test('Should be deterministic', () => {
    expect(
      buildCatchEntries({
        recordId: 'rec-1',
        reference: 'GBR-A-051026-000001',
        snapshot
      })
    ).toStrictEqual(entries)
  })
})
