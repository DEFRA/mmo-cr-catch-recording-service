import {
  ApplicationError,
  isApplicationError
} from '#/common/helpers/errors/application-error.js'
import {
  logDebug,
  logError,
  logWarn
} from '#/common/helpers/logging/trace-log.js'
import {
  ACTOR_KINDS,
  buildCallerActor
} from '#/catch-recording/domain/record-metadata.js'
import { findCatchRecordById } from '#/catch-recording/persistence/catch-persistence.js'

/**
 * Who is acting on a catch record and whose record it is (Admin UI Support F-5.1, F-5.2).
 *
 * A fisher acts only on their own records, so the record owner is the caller. A staff caller acts on any
 * record that has already been submitted, so the record owner is read from the record; the caller stays
 * the actor. Staff can never reach a never-submitted draft (`ADMIN_ACTION_NOT_PERMITTED`), and every
 * write is still guarded by the existing owner and `If-Match` predicate, now against the real owner.
 */

function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

function adminActionNotPermittedError() {
  return new ApplicationError({
    category: 'AUTHORISATION_FAILURE',
    code: 'ADMIN_ACTION_NOT_PERMITTED',
    message: 'This action is not permitted for staff.'
  })
}

/**
 * @typedef {Object} RecordAccess
 * @property {string} ownerUserId the user who owns the record (the persistence owner predicate)
 * @property {string} callerUserId the authenticated caller (idempotency scope, history actor)
 * @property {boolean} isStaff
 * @property {object|undefined} actor the staff actor snapshot to record on history events; fisher
 *   events keep their existing actor-less shape
 */

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ userId: string, kind?: string }} input.authenticationContext
 * @param {string} input.catchRecordId
 * @param {object} [input.callerSnapshot] trusted caller facts, for the staff actor snapshot
 * @returns {Promise<Readonly<RecordAccess>>}
 * @throws {ApplicationError} `CATCH_RECORD_NOT_FOUND`, or `ADMIN_ACTION_NOT_PERMITTED` when staff target a
 *   record that was never submitted
 */
export async function resolveRecordAccess({
  db,
  authenticationContext,
  catchRecordId,
  callerSnapshot
}) {
  try {
    const callerUserId = authenticationContext?.userId

    if (authenticationContext?.kind !== ACTOR_KINDS.STAFF) {
      logDebug({
        journey: 'CATCH-RETRIEVAL',
        reference: catchRecordId,
        entity: 'CATCH-RECORD',
        fn: 'resolveRecordAccess',
        message: 'SUCCESS',
        data: { isStaff: false }
      })
      return Object.freeze({
        ownerUserId: callerUserId,
        callerUserId,
        isStaff: false,
        actor: undefined
      })
    }

    const catchRecord = await findCatchRecordById(db, { id: catchRecordId })
    if (!catchRecord) {
      throw catchRecordNotFoundError()
    }

    if (!(catchRecord.numberOfSubmissions > 0)) {
      throw adminActionNotPermittedError()
    }

    const access = Object.freeze({
      ownerUserId: catchRecord.ownerUserId,
      callerUserId,
      isStaff: true,
      actor: buildCallerActor({
        authenticationContext,
        callerSnapshot,
        vesselId: catchRecord.vessel?.id
      })
    })

    logDebug({
      journey: 'CATCH-RETRIEVAL',
      reference: catchRecord.catchRecordReference ?? catchRecordId,
      entity: 'CATCH-RECORD',
      fn: 'resolveRecordAccess',
      message: 'SUCCESS',
      data: { isStaff: true }
    })

    return access
  } catch (error) {
    if (isApplicationError(error)) {
      logWarn({
        journey: 'CATCH-RETRIEVAL',
        reference: catchRecordId,
        entity: 'CATCH-RECORD',
        fn: 'resolveRecordAccess',
        message: 'DENIED',
        data: { code: error.code }
      })
    } else {
      logError({
        journey: 'CATCH-RETRIEVAL',
        reference: catchRecordId,
        entity: 'CATCH-RECORD',
        fn: 'resolveRecordAccess',
        message: 'FAILURE',
        error
      })
    }
    throw error
  }
}
