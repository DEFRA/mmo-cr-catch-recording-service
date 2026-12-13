import { getCallerSnapshot } from './caller-snapshot.js'

const PLUGIN_NAME = 'capability-enforcement'

describe('getCallerSnapshot', () => {
  test('Should build the snapshot from the auth context and capability decision only', () => {
    const grantedRoles = [{ vesselId: 'VRO5', roleId: 'Owner' }]
    const request = {
      auth: { credentials: { clientId: 'client-1' } },
      plugins: {
        [PLUGIN_NAME]: {
          decision: {
            grantedRoles,
            principal: { displayName: 'A Fisher', roleName: 'Owner' }
          }
        }
      }
    }

    expect(getCallerSnapshot(request)).toEqual({
      clientId: 'client-1',
      displayName: 'A Fisher',
      roleName: 'Owner',
      grantedRoles
    })
  })

  test('Should fall back to nulls and an empty frozen role list when nothing is available', () => {
    const snapshot = getCallerSnapshot({ plugins: {} })

    expect(snapshot).toEqual({
      clientId: null,
      displayName: null,
      roleName: null,
      grantedRoles: []
    })
    expect(Object.isFrozen(snapshot)).toBe(true)
  })
})
