import {
  buildSubmissionLabel,
  toAdminDetail,
  toAdminPage,
  toAdminSummary
} from './admin-catch-record-view.js'

const row = {
  id: 'id-1',
  catchRecordReference: 'GBR-A-010126-000001',
  status: 'SUBMITTED',
  numberOfSubmissions: 1,
  lateSubmission: true,
  retainedCatch: true,
  channel: 'app',
  createdAt: '2026-01-01T10:00:00Z',
  receivedAt: '2026-01-02T10:00:00Z',
  createdBySnapshot: { userId: 'u-1', displayName: 'Alex', vesselRole: null },
  trip: { dateStarted: '2026-01-01', dateEnded: '2026-01-01' },
  vessel: {
    id: 'v-1',
    nameSnapshot: 'Quatro',
    externalMarkSnapshot: 'PH123',
    rssSnapshot: 'C201',
    administrationSnapshot: 'England',
    adminPortSnapshot: { code: 'PLY', name: 'Plymouth' }
  }
}

describe('#admin-catch-record-view', () => {
  test('Should map a list row with a derived display status', () => {
    expect(toAdminSummary(row)).toEqual({
      id: 'id-1',
      reference: 'GBR-A-010126-000001',
      tripStartDate: '2026-01-01',
      tripEndDate: '2026-01-01',
      vessel: {
        id: 'v-1',
        name: 'Quatro',
        pln: 'PH123',
        rssNumber: 'C201',
        administration: 'England',
        adminPort: { code: 'PLY', name: 'Plymouth' }
      },
      createdBy: { userId: 'u-1', displayName: 'Alex', vesselRole: null },
      retainedCatch: true,
      displayStatus: 'late',
      lateSubmission: true,
      channel: 'app',
      createdAt: '2026-01-01T10:00:00Z',
      receivedAt: '2026-01-02T10:00:00Z',
      submissionCount: 1,
      amendmentInProgress: false
    })
  })

  test('Should keep late on an amended row and flag an amendment in progress', () => {
    expect(
      toAdminSummary({ ...row, numberOfSubmissions: 2, status: 'DRAFT' })
    ).toMatchObject({
      displayStatus: 'amended',
      lateSubmission: true,
      amendmentInProgress: true
    })
  })

  test('Should tolerate a row without admin metadata', () => {
    expect(
      toAdminSummary({
        id: 'x',
        catchRecordReference: 'R',
        status: 'SUBMITTED',
        numberOfSubmissions: 1,
        lateSubmission: false,
        retainedCatch: null,
        channel: null,
        createdAt: null,
        receivedAt: null,
        createdBySnapshot: null,
        trip: null,
        vessel: { id: 'v' }
      })
    ).toMatchObject({
      createdBy: null,
      displayStatus: 'received',
      vessel: { id: 'v', name: null, adminPort: null },
      tripEndDate: null
    })
  })

  test('Should build the page envelope with total pages', () => {
    expect(
      toAdminPage({ rows: [row], totalItems: 21 }, { page: 2, pageSize: 10 })
    ).toMatchObject({
      page: 2,
      pageSize: 10,
      totalItems: 21,
      totalPages: 3,
      items: [{ reference: 'GBR-A-010126-000001' }]
    })
    expect(
      toAdminPage({ rows: [], totalItems: 0 }, { page: 1, pageSize: 10 })
        .totalPages
    ).toBe(0)
  })

  test.each([
    [1, 'Original record'],
    [2, 'Amendment 1'],
    [4, 'Amendment 3']
  ])('Should label submission %i as %s', (number, label) => {
    expect(buildSubmissionLabel(number)).toBe(label)
  })

  describe('toAdminDetail', () => {
    const catchRecord = {
      id: 'id-1',
      catchRecordReference: 'GBR-A-010126-000001',
      version: 7,
      status: 'SUBMITTED',
      numberOfSubmissions: 3,
      lateSubmission: true,
      receivedAt: '2026-01-02T10:00:00Z',
      createdAt: '2026-01-01T10:00:00Z',
      createdBySnapshot: {
        userId: 'u-1',
        displayName: 'Alex',
        vesselRole: null
      }
    }
    const snapshot = {
      channel: 'helpline',
      amendment: {
        reason: 'Wrong weight',
        amendedBy: { kind: 'staff', id: 's-1' },
        amendedAt: '2026-02-01T00:00:00Z'
      },
      vessel: row.vessel,
      trip: {
        dateStarted: '2026-01-01',
        dateEnded: '2026-01-02',
        departurePort: {
          id: 'p1',
          codeSnapshot: 'PLY',
          nameSnapshot: 'Plymouth'
        },
        returnPort: { id: 'p2', codeSnapshot: 'NEW', nameSnapshot: 'Newlyn' }
      },
      pairFishing: { enabled: false },
      gears: [
        {
          gear: { id: 'g1', codeSnapshot: 'TBB', nameSnapshot: 'Beam Trawl' },
          characteristics: [
            {
              characteristicId: 'mesh',
              nameSnapshot: 'Mesh Size',
              value: 9,
              unitSnapshot: 'mm'
            }
          ],
          statisticalArea: { codeSnapshot: '46F45' },
          speciesCaught: [
            {
              id: 's1',
              faoCodeSnapshot: 'COD',
              nameSnapshot: 'Cod',
              weightAboveMinimumKg: 0.1,
              weightBelowMinimumKg: 0.2,
              weightLegallyDiscardedKg: null
            }
          ]
        }
      ],
      speciesNotLanded: [
        {
          id: 's2',
          faoCodeSnapshot: 'WHG',
          nameSnapshot: 'Whiting',
          weightAboveMinimumKg: null,
          weightBelowMinimumKg: null,
          weightLegallyDiscardedKg: null
        }
      ]
    }

    test('Should map the selected submission from its stored snapshot', () => {
      const detail = toAdminDetail({
        catchRecord,
        snapshot,
        submissionNumber: 2
      })

      expect(detail).toMatchObject({
        id: 'id-1',
        reference: 'GBR-A-010126-000001',
        concurrencyVersion: 7,
        selectedSubmission: {
          number: 2,
          label: 'Amendment 1',
          isCurrent: false,
          isOriginal: false
        },
        displayStatus: 'amended',
        lateSubmission: true,
        amended: true,
        amendment: { reason: 'Wrong weight' },
        amendmentInProgress: false,
        channel: 'helpline',
        tripEndDate: '2026-01-02',
        departurePort: { nameSnapshot: 'Plymouth' },
        retainedCatch: true
      })
      expect(detail.gears).toEqual([
        {
          sequence: 1,
          gear: { id: 'g1', name: 'Beam Trawl', category: null },
          measurements: [
            { code: 'mesh', label: 'Mesh Size', value: 9, unit: 'mm' }
          ],
          statisticalRectangle: '46F45',
          catches: [
            {
              species: { id: 's1', name: 'Cod', faoCode: 'COD' },
              weightKg: 0.3,
              retainedWeightKg: 0.1,
              belowMinimumSizeKg: 0.2,
              discardedKg: null
            }
          ]
        }
      ])
      expect(detail.speciesNotLanded[0]).toMatchObject({
        weightKg: null,
        retainedWeightKg: null
      })
    })

    test('Should mark the original and current submissions', () => {
      expect(
        toAdminDetail({ catchRecord, snapshot, submissionNumber: 1 })
          .selectedSubmission
      ).toMatchObject({ isOriginal: true, isCurrent: false })
      expect(
        toAdminDetail({ catchRecord, snapshot, submissionNumber: 3 })
          .selectedSubmission
      ).toMatchObject({ isOriginal: false, isCurrent: true })
    })

    test('Should return null for fields an old snapshot does not hold', () => {
      const detail = toAdminDetail({
        catchRecord: {
          ...catchRecord,
          status: 'DRAFT',
          numberOfSubmissions: 1
        },
        snapshot: {},
        submissionNumber: 1
      })

      expect(detail).toMatchObject({
        amendment: null,
        channel: null,
        vessel: { id: null, name: null, adminPort: null },
        departurePort: null,
        pairFishing: null,
        gears: [],
        speciesNotLanded: [],
        amendmentInProgress: true,
        retainedCatch: false
      })
    })
  })
})
