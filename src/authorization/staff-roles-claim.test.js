import {
  extractStaffRoles,
  MAXIMUM_STAFF_ROLES,
  StaffRolesOutcome
} from './staff-roles-claim.js'

describe('#extractStaffRoles', () => {
  test('Should return the plain role ids of the configured claim', () => {
    expect(
      extractStaffRoles({ roles: ['HelplineTeam', 'Observer'] }, 'roles')
    ).toEqual({
      outcome: StaffRolesOutcome.EXTRACTED,
      roles: ['HelplineTeam', 'Observer'],
      receivedRoleCount: 2,
      rejectedRoleCount: 0
    })
  })

  test('Should drop duplicates and invalid entries without repairing them', () => {
    const result = extractStaffRoles(
      { roles: ['A', 'A', ' A', '', 7, null, { a: 1 }, 'x'.repeat(129)] },
      'roles'
    )

    expect(result.outcome).toBe(StaffRolesOutcome.EXTRACTED)
    expect(result.roles).toEqual(['A'])
    expect(result.receivedRoleCount).toBe(8)
    expect(result.rejectedRoleCount).toBe(6)
  })

  test.each([
    ['missing claim', {}, StaffRolesOutcome.MISSING],
    ['null claim', { roles: null }, StaffRolesOutcome.MISSING],
    ['string claim', { roles: 'Admin' }, StaffRolesOutcome.INVALID_TYPE],
    ['object claim', { roles: { a: 1 } }, StaffRolesOutcome.INVALID_TYPE],
    ['empty array', { roles: [] }, StaffRolesOutcome.EMPTY],
    ['only invalid', { roles: ['a b', 1] }, StaffRolesOutcome.NO_VALID_ROLES],
    [
      'inherited claim',
      Object.create({ roles: ['Admin'] }),
      StaffRolesOutcome.MISSING
    ],
    [
      'too many roles',
      {
        roles: Array.from(
          { length: MAXIMUM_STAFF_ROLES + 1 },
          (_, i) => `R${i}`
        )
      },
      StaffRolesOutcome.TOO_MANY
    ]
  ])('Should grant no roles for %s', (_name, claims, outcome) => {
    const result = extractStaffRoles(claims, 'roles')

    expect(result.outcome).toBe(outcome)
    expect(result.roles).toEqual([])
  })

  test.each([undefined, null, ''])(
    'Should grant no roles when the claim name is %j',
    (claimName) => {
      expect(extractStaffRoles({ roles: ['Admin'] }, claimName)).toMatchObject({
        outcome: StaffRolesOutcome.NOT_CONFIGURED,
        roles: []
      })
    }
  )

  test('Should return a frozen result', () => {
    expect(
      Object.isFrozen(extractStaffRoles({ roles: ['A'] }, 'roles').roles)
    ).toBe(true)
  })
})
