import { buildAdminSearchFields } from '#/catch-recording/domain/admin-search-text.js'
import { CHANNELS } from '#/catch-recording/domain/channel-policy.js'
import { getTrustedBusinessDate } from '#/catch-recording/domain/business-date.js'
import {
  ACTOR_KINDS,
  buildSubmissionEntry,
  calculateLateSubmission,
  deriveRetainedCatch
} from '#/catch-recording/domain/record-metadata.js'

/**
 * Admin UI Support record metadata (F-2.4, F-2.6) for one submission. Pure: the caller supplies the
 * trusted submission time, the business timezone and the configured late threshold.
 *
 * Rules:
 * - first submission: `receivedAt` is the submission time, `amendment` is `null`, and `lateSubmission` is
 *   computed once from the trip end date;
 * - resubmission: `lateSubmission` and `receivedAt` are carried from the record unchanged (never
 *   recomputed, even if the trip end date was edited) and `amendment` is the one built at edit-start.
 */

/**
 * The additive fields stored in this submission's immutable snapshot artifact.
 *
 * @param {Object} input
 * @param {object} input.catchRecord the authoritative pre-commit record
 * @param {string} input.submittedAt
 * @param {boolean} input.isResubmission
 * @param {string} input.businessTimezone
 * @param {number|null|undefined} input.lateSubmissionThresholdDays
 * @param {string} [input.submitterKind] the submitting actor's kind; a staff submission is always `helpline`
 * @returns {{ channel: string|null, lateSubmission: boolean, receivedAt: string|null,
 *   amendment: object|null }}
 */
export function buildSnapshotMetadata({
  catchRecord,
  submittedAt,
  isResubmission,
  businessTimezone,
  lateSubmissionThresholdDays,
  submitterKind
}) {
  if (isResubmission) {
    return {
      channel:
        submitterKind === ACTOR_KINDS.STAFF
          ? CHANNELS.HELPLINE
          : (catchRecord.channel ?? null),
      lateSubmission: catchRecord.lateSubmission ?? false,
      receivedAt: catchRecord.receivedAt ?? null,
      amendment: catchRecord.amendment ?? null
    }
  }

  return {
    channel: catchRecord.channel ?? null,
    lateSubmission: calculateLateSubmission({
      tripEndDate: catchRecord.trip?.dateEnded,
      receivedDate: getTrustedBusinessDate({
        timezone: businessTimezone,
        now: () => new Date(submittedAt)
      }),
      thresholdDays: lateSubmissionThresholdDays
    }),
    receivedAt: submittedAt,
    amendment: null
  }
}

function toFirstSubmission(snapshot) {
  return {
    lateSubmission: snapshot.lateSubmission ?? false,
    receivedAt: snapshot.receivedAt ?? snapshot.submittedAt
  }
}

// A staff amendment is always a helpline-channel submission
function resolveSubmissionChannel({ staffAmendment, snapshot, catchRecord }) {
  return staffAmendment
    ? CHANNELS.HELPLINE
    : (snapshot.channel ?? catchRecord.channel ?? null)
}

/**
 * The metadata committed atomically with the submission, derived from the snapshot that was stored as the
 * artifact (so a crash-recovered snapshot and the database always agree).
 *
 * @param {Object} input
 * @param {object} input.catchRecord the authoritative pre-commit record
 * @param {object} input.snapshot the stored immutable snapshot
 * @param {boolean} input.isResubmission
 * @param {object} input.actor the submitting actor snapshot
 * @returns {{ retainedCatch: boolean, adminSearch: object, firstSubmission?: { lateSubmission: boolean, receivedAt: string },
 *   submissionEntry: object }}
 */
export function buildCommitMetadata({
  catchRecord,
  snapshot,
  isResubmission,
  actor
}) {
  const amendment = snapshot.amendment ?? null
  // The submitting actor decides the channel, so it always agrees with the snapshot's channel
  const staffAmendment =
    (actor ?? amendment?.amendedBy)?.kind === ACTOR_KINDS.STAFF

  return {
    retainedCatch: deriveRetainedCatch(catchRecord),
    adminSearch: buildAdminSearchFields({
      catchRecordReference: catchRecord.catchRecordReference,
      vessel: snapshot.vessel ?? catchRecord.vessel,
      createdBySnapshot:
        snapshot.createdBySnapshot ?? catchRecord.createdBySnapshot
    }),
    ...(isResubmission ? {} : { firstSubmission: toFirstSubmission(snapshot) }),
    submissionEntry: buildSubmissionEntry({
      number: snapshot.numberOfSubmissions,
      submittedAt: snapshot.submittedAt,
      receivedAt: snapshot.submittedAt,
      actor,
      channel: resolveSubmissionChannel({
        staffAmendment,
        snapshot,
        catchRecord
      }),
      amendment,
      lateSubmission: snapshot.lateSubmission ?? false
    })
  }
}

/**
 * Builds the exact immutable snapshot that will be stored as the JSON artifact and used to generate the
 * PDF receipt. Excludes `artifacts` (which describes the submission, not itself - including it would be
 * self-referential) and the purely mechanical `version` counter (an optimistic-concurrency detail, not
 * business evidence). Never mutates `catchRecord`.
 *
 * @param {object} catchRecord the authoritative persisted record (pre-commit)
 * @param {{ submissionNumber: number, submittedAt: string, submittedBy: string,
 *   snapshotMetadata: object }} facts `snapshotMetadata` is the additive Admin UI Support metadata
 *   (`channel`, `lateSubmission`, `receivedAt`, `amendment`); old artifacts are never rewritten
 * @returns {object}
 */
export function buildImmutableSnapshot(
  catchRecord,
  { submissionNumber, submittedAt, submittedBy, snapshotMetadata }
) {
  // `historySequence`, `submissions` and `retainedCatch` are mutable root bookkeeping, not evidence of
  // this submission
  const {
    artifacts,
    version,
    historySequence,
    submissions,
    retainedCatch,
    ...businessFields
  } = catchRecord

  return {
    ...businessFields,
    ...snapshotMetadata,
    status: 'SUBMITTED',
    numberOfSubmissions: submissionNumber,
    hasUnsubmittedChanges: false,
    submittedAt,
    submittedBy,
    updatedAt: submittedAt,
    updatedBy: submittedBy
  }
}
