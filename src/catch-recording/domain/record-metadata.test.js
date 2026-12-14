import {
  buildCallerActor,
  calculateLateSubmission,
  deriveRetainedCatch,
  deriveVesselRole
} from './record-metadata.js'

describe('#deriveVesselRole', () => {
  test.each([
    ['owner', 'Owner (Nominee)'],
    ['SKIPPER', 'Skipper (Master)']
  ])('Should map the %s assignment for that vessel', (roleId, expected) => {
    expect(
      deriveVesselRole({
        vesselId: 'v-1',
        grantedRoles: [
          { vesselId: 'v-2', roleId: 'skipper' },
          { vesselId: 'v-1', roleId }
        ]
      })
    ).toBe(expected)
  })

  test('Should never use another vessel assignment and should fall back safely', () => {
    expect(
      deriveVesselRole({
        vesselId: 'v-1',
        grantedRoles: [{ vesselId: 'v-2', roleId: 'owner' }]
      })
    ).toBeNull()
    expect(
      deriveVesselRole({ vesselId: 'v-1', roleName: 'Skipper (Master)' })
    ).toBe('Skipper (Master)')
    expect(
      deriveVesselRole({ vesselId: 'v-1', roleName: 'Administrator' })
    ).toBeNull()
  })
})

describe('#calculateLateSubmission', () => {
  test.each([
    ['D+3 with threshold 2 is late', '2026-01-10', '2026-01-13', 2, true],
    ['D+2 with threshold 2 is not late', '2026-01-10', '2026-01-12', 2, false],
    [
      'same day with threshold 0 is not late',
      '2026-01-10',
      '2026-01-10',
      0,
      false
    ],
    ['D+1 with threshold 0 is late', '2026-01-10', '2026-01-11', 0, true],
    [
      'an unset threshold is never late',
      '2026-01-10',
      '2026-06-01',
      null,
      false
    ],
    [
      'an unusable trip end date is never late',
      undefined,
      '2026-01-13',
      2,
      false
    ]
  ])('%s', (_name, tripEndDate, receivedDate, thresholdDays, expected) => {
    expect(
      calculateLateSubmission({ tripEndDate, receivedDate, thresholdDays })
    ).toBe(expected)
  })
})

describe('#deriveRetainedCatch', () => {
  test('Should be true when any species entry has weight above the minimum', () => {
    expect(
      deriveRetainedCatch({
        gears: [{ speciesCaught: [{ weightAboveMinimumKg: 0 }] }],
        speciesNotLanded: [{ weightAboveMinimumKg: 1.5 }]
      })
    ).toBe(true)
    expect(
      deriveRetainedCatch({
        gears: [{ speciesCaught: [{ weightAboveMinimumKg: 2 }] }]
      })
    ).toBe(true)
  })

  test('Should be false when no entry retains weight', () => {
    expect(
      deriveRetainedCatch({
        gears: [{ speciesCaught: [{ weightAboveMinimumKg: 0 }] }],
        speciesNotLanded: []
      })
    ).toBe(false)
    expect(deriveRetainedCatch({})).toBe(false)
  })
})

describe('#buildCallerActor', () => {
  test('Should build a user actor with the caller vessel role', () => {
    expect(
      buildCallerActor({
        authenticationContext: { userId: 'u-1', kind: 'user' },
        callerSnapshot: {
          displayName: 'A Fisher',
          grantedRoles: [{ vesselId: 'v-1', roleId: 'owner' }]
        },
        vesselId: 'v-1'
      })
    ).toEqual({
      kind: 'user',
      id: 'u-1',
      displayName: 'A Fisher',
      role: 'Owner (Nominee)'
    })
  })

  test('Should build a staff actor from the published role label', () => {
    expect(
      buildCallerActor({
        authenticationContext: { userId: 's-1', kind: 'staff' },
        callerSnapshot: { displayName: 'Agent', roleName: 'Helpline' },
        vesselId: 'v-1'
      })
    ).toEqual({
      kind: 'staff',
      id: 's-1',
      displayName: 'Agent',
      role: 'Helpline'
    })
  })
})
