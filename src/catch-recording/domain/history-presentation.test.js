import {
  ADMIN_HISTORY_ACTIONS,
  ADMIN_VISIBLE_HISTORY_EVENT_TYPES,
  STAFF_ACTOR_FISHER_LABEL,
  channelLabel,
  renderAdminActionText,
  toAdminActor,
  toFisherActor
} from './history-presentation.js'

describe('#history-presentation', () => {
  test('Should map stored event types to staff action codes and expose only those types', () => {
    expect(ADMIN_VISIBLE_HISTORY_EVENT_TYPES).toEqual([
      'DRAFT_CREATED',
      'SUBMITTED',
      'COMPLETED',
      'EDIT_STARTED',
      'RESUBMITTED',
      'NOTE_ADDED'
    ])
    expect(ADMIN_HISTORY_ACTIONS.RESUBMITTED).toBe('TRIP_AMENDED')
  })

  test.each([
    ['web', 'Web'],
    ['app', 'App'],
    ['helpline', 'Helpline'],
    ['automated', 'Automated service'],
    ['other', null]
  ])('Should label the channel %s as %s', (channel, label) => {
    expect(channelLabel(channel)).toBe(label)
  })

  test.each([
    [{ eventType: 'DRAFT_CREATED' }, 'Trip created'],
    [{ eventType: 'SUBMITTED', channel: 'app' }, 'Trip submitted via App'],
    [{ eventType: 'SUBMITTED' }, 'Trip submitted'],
    [{ eventType: 'COMPLETED' }, 'Trip received'],
    [{ eventType: 'EDIT_STARTED' }, 'Amendment started'],
    [
      {
        eventType: 'RESUBMITTED',
        metadata: { amendmentNumber: 2, reason: 'Wrong species' }
      },
      'Amendment 2: Wrong species'
    ],
    [{ eventType: 'RESUBMITTED', metadata: {} }, 'Trip amended'],
    [{ eventType: 'NOTE_ADDED' }, 'Note added']
  ])('Should render %j as "%s"', (event, text) => {
    expect(renderAdminActionText(event)).toBe(text)
  })

  test('Should keep the full actor for staff and null the missing optional fields', () => {
    expect(toAdminActor({ kind: 'user', id: 'u-1' })).toEqual({
      kind: 'user',
      id: 'u-1',
      displayName: null,
      role: null
    })
  })

  test('Should redact a staff actor for the fisher and keep the user identifier otherwise', () => {
    expect(
      toFisherActor({
        actorUserId: 'staff-1',
        actor: { kind: 'staff', id: 'staff-1' }
      })
    ).toBe(STAFF_ACTOR_FISHER_LABEL)
    expect(
      toFisherActor({ actorUserId: 'u-1', actor: { kind: 'user', id: 'u-1' } })
    ).toBe('u-1')
    expect(toFisherActor({ actorUserId: 'u-1' })).toBe('u-1')
  })
})
