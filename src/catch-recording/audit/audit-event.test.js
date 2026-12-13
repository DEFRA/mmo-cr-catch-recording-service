import {
  AUDIT_ACTION_CODES,
  buildArtifactDownloadAuditEvent,
  buildDataExportAuditEvent,
  buildLifecycleAuditEvent
} from './audit-event.js'

const RECORD = {
  id: 'record-1',
  catchRecordReference: 'CR-2026-0001',
  ownerUserId: 'owner-1',
  createdBySnapshot: {
    userId: 'owner-1',
    displayName: 'Ada Fisher',
    vesselRole: 'Skipper'
  },
  vessel: {
    id: 'vessel-1',
    externalMarkSnapshot: 'PLN123',
    nameSnapshot: 'Sea Wolf'
  }
}

const HISTORY_EVENT = {
  id: '665f1f77bcf86cd799439011',
  catchRecordId: 'record-1',
  ownerUserId: 'owner-1',
  eventType: 'SUBMITTED',
  timestamp: '2026-03-01T10:00:00.000Z',
  actorUserId: 'owner-1',
  actor: { kind: 'user', id: 'owner-1', displayName: 'Ada Fisher', role: null },
  channel: 'web',
  metadata: { submissionNumber: 1 }
}

const STAFF = {
  kind: 'staff',
  id: 'staff-1',
  displayName: 'Sam',
  role: 'Admin'
}

describe('#audit-event', () => {
  describe('buildLifecycleAuditEvent', () => {
    test('Should derive the F-10.2 payload from the history event and record', () => {
      const event = buildLifecycleAuditEvent({
        historyEvent: HISTORY_EVENT,
        record: RECORD
      })

      expect(event).toEqual({
        eventId: HISTORY_EVENT.id,
        occurredAt: HISTORY_EVENT.timestamp,
        sourceService: 'catch-recording',
        recordType: 'trip',
        recordReference: { id: 'record-1', display: 'CR-2026-0001' },
        action: {
          code: AUDIT_ACTION_CODES.SUBMITTED,
          text: expect.any(String)
        },
        actor: HISTORY_EVENT.actor,
        subjectUser: {
          id: 'owner-1',
          displayName: 'Ada Fisher',
          vesselRole: 'Skipper'
        },
        vessel: { id: 'vessel-1', pln: 'PLN123', name: 'Sea Wolf' },
        details: { submissionNumber: 1, channel: 'web' }
      })
    })

    test('Should return null for a history event that is not an audited action', () => {
      expect(
        buildLifecycleAuditEvent({
          historyEvent: { ...HISTORY_EVENT, eventType: 'SECTION_SAVED' },
          record: RECORD
        })
      ).toBeNull()
    })

    test('Should carry the amendment reason but never invent missing record fields', () => {
      const event = buildLifecycleAuditEvent({
        historyEvent: {
          ...HISTORY_EVENT,
          eventType: 'EDIT_STARTED',
          metadata: { reason: 'Wrong weight', amendmentNumber: 2, extra: 'x' }
        },
        record: { id: 'record-1', ownerUserId: 'owner-1' }
      })

      expect(event.details).toEqual({
        reason: 'Wrong weight',
        amendmentNumber: 2,
        channel: 'web'
      })
      expect(event.vessel).toEqual({ id: null, pln: null, name: null })
      expect(event.subjectUser.displayName).toBeNull()
    })
  })

  describe('buildArtifactDownloadAuditEvent', () => {
    test('Should describe the download with a fresh event id', () => {
      const now = new Date('2026-03-02T09:00:00.000Z')
      const input = {
        record: RECORD,
        actor: STAFF,
        submissionNumber: 2,
        artifactType: 'pdf',
        now
      }
      const first = buildArtifactDownloadAuditEvent(input)
      const second = buildArtifactDownloadAuditEvent(input)

      expect(first).toMatchObject({
        occurredAt: '2026-03-02T09:00:00.000Z',
        action: { code: 'TRIP_ARTIFACT_DOWNLOADED' },
        actor: STAFF,
        recordReference: { id: 'record-1', display: 'CR-2026-0001' },
        details: { submissionNumber: 2, artifactType: 'pdf' }
      })
      expect(first.eventId).not.toBe(second.eventId)
    })
  })

  describe('buildDataExportAuditEvent', () => {
    test('Should name the filters, rows and completion and carry no record reference', () => {
      const event = buildDataExportAuditEvent({
        actor: STAFF,
        exportKind: 'catch-records',
        filters: { status: 'SUBMITTED' },
        rowCount: 1,
        completed: false
      })

      expect(event).toMatchObject({
        action: { code: 'TRIP_DATA_EXPORTED' },
        recordReference: null,
        subjectUser: null,
        details: {
          exportKind: 'catch-records',
          filters: { status: 'SUBMITTED' },
          rowCount: 1,
          completed: false
        }
      })
      expect(event.action.text).toBe('Exported 1 catch-records row')
    })
  })
})
