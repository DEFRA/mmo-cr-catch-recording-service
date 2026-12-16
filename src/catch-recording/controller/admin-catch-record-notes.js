import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import {
  logDebug,
  logError,
  logInfo
} from '#/common/helpers/logging/trace-log.js'
import { findSubmittedCatchRecordByReference } from '#/catch-recording/persistence/catch-admin-persistence.js'
import {
  appendCatchNote,
  findCatchNoteById,
  listCatchNotesPage
} from '#/catch-recording/persistence/catch-notes-persistence.js'
import {
  appendCatchHistoryEvent,
  CATCH_HISTORY_EVENT_TYPES
} from '#/catch-recording/persistence/catch-history-persistence.js'
import {
  claimIdempotency,
  completeIdempotencyClaim,
  IDEMPOTENCY_CLAIM_OUTCOMES
} from '#/catch-recording/persistence/catch-idempotency-persistence.js'
import { IDEMPOTENCY_OPERATION_SCOPES } from '#/catch-recording/persistence/idempotency-operation-scope.js'
import { computeRequestFingerprint } from '#/catch-recording/persistence/idempotency-fingerprint.js'
import { ACTOR_KINDS } from '#/catch-recording/domain/record-metadata.js'
import { validateNoteText } from '#/catch-recording/domain/note-text.js'

/**
 * The staff trip-notes use cases (Admin UI Support F-7). Notes are immutable, staff-only and live in their
 * own collection; adding one also appends a `NOTE_ADDED` history event. The two writes are not one
 * transaction: the note is written first, so a failure in between leaves a note without its timeline
 * entry, never a timeline entry without its note.
 */

async function requireSubmittedRecord(db, reference) {
  const catchRecord = await findSubmittedCatchRecordByReference(db, {
    reference
  })
  if (!catchRecord) {
    throw new ApplicationError({
      category: 'RESOURCE_NOT_FOUND',
      code: 'CATCH_RECORD_NOT_FOUND',
      message: 'The requested catch record could not be found.'
    })
  }

  return catchRecord
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string} input.reference
 * @param {number} input.page
 * @param {number} input.pageSize
 * @returns {Promise<object>} `{ items, page, pageSize, totalItems, totalPages }`, newest first
 * @throws {ApplicationError} `CATCH_RECORD_NOT_FOUND` for an unknown or never-submitted record
 */
export async function listAdminCatchRecordNotes({
  db,
  reference,
  page,
  pageSize
}) {
  try {
    const catchRecord = await requireSubmittedRecord(db, reference)
    const { notes, totalItems } = await listCatchNotesPage(db, {
      catchRecordId: catchRecord.id,
      page,
      pageSize
    })

    logDebug({
      journey: 'ADMIN-NOTES',
      reference,
      entity: 'CATCH-NOTES',
      fn: 'listAdminCatchRecordNotes',
      message: 'SUCCESS',
      data: { page, pageSize, totalItems }
    })

    return {
      items: notes,
      page,
      pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / pageSize)
    }
  } catch (error) {
    logError({
      journey: 'ADMIN-NOTES',
      reference,
      entity: 'CATCH-NOTES',
      fn: 'listAdminCatchRecordNotes',
      message: 'FAILURE',
      error
    })
    throw error
  }
}

async function claimNote({ db, author, catchRecordId, text, idempotencyKey }) {
  const operationScope = IDEMPOTENCY_OPERATION_SCOPES.ADD_NOTE
  const fingerprint = computeRequestFingerprint({
    operationScope,
    idempotencyKey,
    allowedFields: ['catchRecordId', 'text'],
    semanticInput: { catchRecordId, text }
  })
  const claim = await claimIdempotency(db, {
    ownerUserId: author.id,
    operationScope,
    idempotencyKey,
    resourceId: catchRecordId,
    fingerprint
  })

  if (claim.outcome === IDEMPOTENCY_CLAIM_OUTCOMES.IN_PROGRESS) {
    throw new ApplicationError({
      category: 'IDEMPOTENCY_CONFLICT',
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      message: 'An identical request is already being processed.'
    })
  }

  return { fingerprint, claim }
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {string} input.reference
 * @param {unknown} input.text untrusted; validated here
 * @param {{ id: string, displayName: string|null, role: string|null }} input.author the trusted staff snapshot
 * @param {string} [input.idempotencyKey]
 * @returns {Promise<Readonly<object>>} the note (the original note again on an idempotent replay)
 * @throws {ApplicationError} `BUSINESS_VALIDATION_FAILURE` for invalid text; `CATCH_RECORD_NOT_FOUND`;
 *   `IDEMPOTENCY_CONFLICT` for a reused key with a different note or one still in progress
 */
export async function addAdminCatchRecordNote({
  db,
  reference,
  text,
  author,
  idempotencyKey
}) {
  try {
    const noteText = validateNoteText(text)
    const catchRecord = await requireSubmittedRecord(db, reference)

    let idempotency
    if (idempotencyKey) {
      idempotency = await claimNote({
        db,
        author,
        catchRecordId: catchRecord.id,
        text: noteText,
        idempotencyKey
      })
      if (idempotency.claim.outcome === IDEMPOTENCY_CLAIM_OUTCOMES.REPLAY) {
        const original = await findCatchNoteById(db, {
          catchRecordId: catchRecord.id,
          noteId: idempotency.claim.result.noteId
        })
        if (original) {
          logInfo({
            journey: 'ADMIN-NOTES',
            reference,
            entity: 'CATCH-NOTES',
            fn: 'addAdminCatchRecordNote',
            message: 'SUCCESS',
            data: { noteId: original.id, replay: true }
          })
          return original
        }
      }
    }

    const createdAt = new Date().toISOString()
    const note = await appendCatchNote(db, {
      catchRecordId: catchRecord.id,
      text: noteText,
      createdAt,
      author
    })

    await appendCatchHistoryEvent(db, {
      catchRecordId: catchRecord.id,
      ownerUserId: catchRecord.ownerUserId,
      eventType: CATCH_HISTORY_EVENT_TYPES.NOTE_ADDED,
      timestamp: createdAt,
      actorUserId: author.id,
      actor: {
        kind: ACTOR_KINDS.STAFF,
        id: author.id,
        displayName: author.displayName,
        role: author.role
      }
    })

    if (idempotency) {
      await completeIdempotencyClaim(db, {
        ownerUserId: author.id,
        operationScope: IDEMPOTENCY_OPERATION_SCOPES.ADD_NOTE,
        idempotencyKey,
        resourceId: catchRecord.id,
        fingerprint: idempotency.fingerprint,
        result: { noteId: note.id },
        allowedResultFields: ['noteId']
      })
    }

    logInfo({
      journey: 'ADMIN-NOTES',
      reference,
      entity: 'CATCH-NOTES',
      fn: 'addAdminCatchRecordNote',
      message: 'SUCCESS',
      data: { noteId: note.id }
    })

    return note
  } catch (error) {
    logError({
      journey: 'ADMIN-NOTES',
      reference,
      entity: 'CATCH-NOTES',
      fn: 'addAdminCatchRecordNote',
      message: 'FAILURE',
      error
    })
    throw error
  }
}
