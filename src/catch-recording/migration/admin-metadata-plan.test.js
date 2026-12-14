import {
  ADMIN_METADATA_VERSION,
  createBackfillGaps,
  planAdminMetadataBackfill
} from './admin-metadata-plan.js'

const vesselAdditions = {
  administrationSnapshot: 'England',
  adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
}

const legacyRecord = (overrides = {}) => ({
  _id: 'rec-1',
  catchRecordReference: 'GBR-A-051026-000001',
  ownerUserId: 'owner-1',
  numberOfSubmissions: 1,
  submittedAt: '2026-10-06T10:00:00.000Z',
  vessel: { nameSnapshot: 'Sea Star', rssSnapshot: 'RSS1' },
  ...overrides
})

const plan = (record, overrides = {}) => {
  const gaps = createBackfillGaps()
  const { set } = planAdminMetadataBackfill({
    record,
    latestSnapshot: { gears: [] },
    submissionTimes: new Map(),
    displayName: 'Ada Lovelace',
    vesselAdditions,
    gaps,
    ...overrides
  })
  return { set, gaps }
}

describe('#planAdminMetadataBackfill', () => {
  test('Should fill every PRD F-2.7 field for a legacy single-submission record', () => {
    const { set, gaps } = plan(legacyRecord())

    expect(set).toMatchObject({
      createdBySnapshot: {
        userId: 'owner-1',
        displayName: 'Ada Lovelace',
        vesselRole: null
      },
      channel: 'app',
      receivedAt: '2026-10-06T10:00:00.000Z',
      retainedCatch: false,
      lateSubmission: false,
      amendment: null,
      'vessel.administrationSnapshot': 'England',
      'vessel.adminPortSnapshot': { code: 'PLY', name: 'Plymouth' },
      adminMetadataVersion: ADMIN_METADATA_VERSION
    })
    expect(set.submissions).toStrictEqual([
      expect.objectContaining({
        number: 1,
        submittedAt: '2026-10-06T10:00:00.000Z',
        channel: 'app',
        amendment: null,
        lateSubmission: false,
        actor: expect.objectContaining({ kind: 'user', id: 'owner-1' })
      })
    ])
    expect(set.searchText).toContain('ada lovelace')
    expect(set.adminPortSearchText).toContain('plymouth')
    expect(gaps).toStrictEqual(createBackfillGaps())
  })

  test('Should derive retainedCatch from the latest snapshot', () => {
    const latestSnapshot = {
      gears: [{ speciesCaught: [{ weightAboveMinimumKg: 3 }] }]
    }

    expect(plan(legacyRecord(), { latestSnapshot }).set.retainedCatch).toBe(
      true
    )
    expect(
      plan(legacyRecord(), { latestSnapshot: null }).set.retainedCatch
    ).toBeNull()
  })

  test('Should recover only the latest amendment and recorded submission times', () => {
    const record = legacyRecord({
      numberOfSubmissions: 3,
      amendmentReason: 'Weights corrected'
    })
    const submissionTimes = new Map([
      [1, '2026-10-06T10:00:00.000Z'],
      [2, '2026-10-07T10:00:00.000Z']
    ])

    const { set, gaps } = plan(record, { submissionTimes })

    expect(set.receivedAt).toBe('2026-10-06T10:00:00.000Z')
    expect(set.amendment).toStrictEqual({
      reason: 'Weights corrected',
      amendedBy: expect.objectContaining({ kind: 'user', id: 'owner-1' }),
      amendedAt: null
    })
    expect(set.submissions.map((entry) => entry.number)).toStrictEqual([
      1, 2, 3
    ])
    expect(set.submissions.map((entry) => entry.amendment)).toStrictEqual([
      null,
      null,
      set.amendment
    ])
    // Submission 3 falls back to the record's own submittedAt
    expect(set.submissions[2].submittedAt).toBe('2026-10-06T10:00:00.000Z')
    expect(gaps.submissionTimeUnknown).toBe(0)
  })

  test('Should leave a value the live writer already stored untouched and merge submissions', () => {
    const live = {
      number: 2,
      submittedAt: '2026-10-08T10:00:00.000Z',
      receivedAt: '2026-10-08T10:00:00.000Z',
      actor: { kind: 'staff', id: 's1', displayName: 'Staff', role: null },
      channel: 'helpline',
      amendment: { reason: 'Live' },
      lateSubmission: false
    }
    const record = legacyRecord({
      numberOfSubmissions: 2,
      channel: 'web',
      receivedAt: '2026-10-05T00:00:00.000Z',
      lateSubmission: true,
      retainedCatch: true,
      createdBySnapshot: {
        userId: 'owner-1',
        displayName: 'Live Name',
        vesselRole: 'Owner (Nominee)'
      },
      amendment: { reason: 'Live' },
      submissions: [live],
      vessel: {
        nameSnapshot: 'Sea Star',
        administrationSnapshot: 'Wales',
        adminPortSnapshot: null
      }
    })

    const { set } = plan(record)

    expect(Object.keys(set).sort()).toStrictEqual(
      expect.arrayContaining(['submissions', 'adminMetadataVersion'])
    )
    for (const field of [
      'channel',
      'receivedAt',
      'lateSubmission',
      'retainedCatch',
      'createdBySnapshot',
      'amendment',
      'vessel.administrationSnapshot',
      'vessel.adminPortSnapshot'
    ]) {
      expect(set).not.toHaveProperty([field])
    }
    expect(set.submissions).toHaveLength(2)
    expect(set.submissions[1]).toBe(live)
    expect(set.submissions[0]).toMatchObject({ number: 1, channel: 'web' })
  })

  test('Should store null and count the gap for every value it cannot recover', () => {
    const record = legacyRecord({
      numberOfSubmissions: 2,
      submittedAt: undefined
    })

    const { set, gaps } = plan(record, {
      displayName: null,
      vesselAdditions: null,
      latestSnapshot: null
    })

    expect(set.createdBySnapshot.displayName).toBeNull()
    expect(set.receivedAt).toBeNull()
    expect(set.retainedCatch).toBeNull()
    expect(set['vessel.administrationSnapshot']).toBeNull()
    expect(set['vessel.adminPortSnapshot']).toBeNull()
    expect(set.submissions.map((entry) => entry.submittedAt)).toStrictEqual([
      null,
      null
    ])
    expect(gaps).toMatchObject({
      displayNameUnresolved: 1,
      receivedAtUnknown: 1,
      submissionTimeUnknown: 2,
      vesselSnapshotUnavailable: 1
    })
  })

  test('Should not rebuild search fields that are already complete', () => {
    const complete = plan(legacyRecord()).set
    const searchFields = Object.fromEntries(
      Object.entries(complete).filter(([key]) =>
        key.toLowerCase().includes('search')
      )
    )
    const record = legacyRecord({
      ...searchFields,
      createdBySnapshot: complete.createdBySnapshot,
      channel: 'app',
      receivedAt: complete.receivedAt,
      retainedCatch: false,
      lateSubmission: false,
      amendment: null,
      submissions: complete.submissions,
      vessel: {
        nameSnapshot: 'Sea Star',
        administrationSnapshot: 'England',
        adminPortSnapshot: null
      }
    })

    const { set } = plan(record)

    expect(set).toStrictEqual({ adminMetadataVersion: ADMIN_METADATA_VERSION })
  })
})
