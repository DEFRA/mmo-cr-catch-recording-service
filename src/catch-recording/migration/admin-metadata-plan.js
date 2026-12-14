import {
  ADMIN_SEARCH_FIELD_NAMES,
  buildAdminSearchFields
} from '#/catch-recording/domain/admin-search-text.js'
import { CHANNELS } from '#/catch-recording/domain/channel-policy.js'
import {
  ACTOR_KINDS,
  buildActor,
  buildAmendment,
  buildCreatedBySnapshot,
  buildSubmissionEntry,
  deriveRetainedCatch
} from '#/catch-recording/domain/record-metadata.js'

/** Marks a record whose admin metadata has been back-filled (PRD C.4). */
export const ADMIN_METADATA_VERSION = 1

const MINIMUM_AMENDED_SUBMISSIONS = 2
const VESSEL_ADDITION_FIELDS = Object.freeze([
  'administrationSnapshot',
  'adminPortSnapshot'
])

const isMissing = (value) => value === undefined

/**
 * The back-fill value for each submission number: the recorded submission time when the lifecycle
 * history has one, otherwise the record's own `submittedAt` for the latest submission, otherwise `null`.
 */
function resolveSubmissionTime({ record, submissionTimes, number }) {
  return (
    submissionTimes.get(number) ??
    (number === record.numberOfSubmissions
      ? (record.submittedAt ?? null)
      : null)
  )
}

function planCreatedBy({ record, displayName, set, gaps }) {
  if (!isMissing(record.createdBySnapshot)) {
    return record.createdBySnapshot
  }

  set.createdBySnapshot = buildCreatedBySnapshot({
    userId: record.ownerUserId,
    displayName,
    vesselRole: null
  })
  if (set.createdBySnapshot.displayName === null) {
    gaps.displayNameUnresolved += 1
  }
  return set.createdBySnapshot
}

function planAmendment({ record, displayName, set }) {
  if (!isMissing(record.amendment)) {
    return record.amendment
  }

  const amended =
    record.numberOfSubmissions >= MINIMUM_AMENDED_SUBMISSIONS &&
    typeof record.amendmentReason === 'string'
  set.amendment = amended
    ? buildAmendment({
        reason: record.amendmentReason,
        amendedBy: buildActor({
          kind: ACTOR_KINDS.USER,
          id: record.ownerUserId,
          displayName
        }),
        amendedAt: null
      })
    : null
  return set.amendment
}

function planReceivedAt({ record, submissionTimes, set, gaps }) {
  if (!isMissing(record.receivedAt)) {
    return
  }

  set.receivedAt = resolveSubmissionTime({ record, submissionTimes, number: 1 })
  if (set.receivedAt === null) {
    gaps.receivedAtUnknown += 1
  }
}

function planSubmissions({
  record,
  submissionTimes,
  displayName,
  channel,
  amendment,
  set,
  gaps
}) {
  const existing = Array.isArray(record.submissions) ? record.submissions : []
  const known = new Set(existing.map((entry) => entry.number))
  const added = []

  for (let number = 1; number <= record.numberOfSubmissions; number += 1) {
    if (known.has(number)) {
      continue
    }

    const submittedAt = resolveSubmissionTime({
      record,
      submissionTimes,
      number
    })
    if (submittedAt === null) {
      gaps.submissionTimeUnknown += 1
    }
    added.push(
      buildSubmissionEntry({
        number,
        submittedAt,
        receivedAt: submittedAt,
        actor: buildActor({
          kind: ACTOR_KINDS.USER,
          id: record.ownerUserId,
          displayName
        }),
        channel,
        amendment: number === record.numberOfSubmissions ? amendment : null,
        lateSubmission: false
      })
    )
  }

  if (added.length > 0) {
    set.submissions = [...existing, ...added].sort(
      (a, b) => a.number - b.number
    )
  }
}

function planVessel({ record, vesselAdditions, set, gaps }) {
  let completed = true
  for (const field of VESSEL_ADDITION_FIELDS) {
    if (isMissing(record.vessel?.[field])) {
      set[`vessel.${field}`] = vesselAdditions?.[field] ?? null
      completed &&= vesselAdditions !== null && vesselAdditions !== undefined
    }
  }

  if (!completed) {
    gaps.vesselSnapshotUnavailable += 1
  }
}

function planSearchFields({ record, set, createdBySnapshot }) {
  const vesselChanged = Object.keys(set).some((key) =>
    key.startsWith('vessel.')
  )
  const stale =
    ADMIN_SEARCH_FIELD_NAMES.some((name) => isMissing(record[name])) ||
    vesselChanged ||
    set.createdBySnapshot !== undefined

  if (!stale) {
    return
  }

  const vessel = { ...record.vessel }
  for (const field of VESSEL_ADDITION_FIELDS) {
    if (set[`vessel.${field}`] !== undefined) {
      vessel[field] = set[`vessel.${field}`]
    }
  }

  Object.assign(
    set,
    buildAdminSearchFields({
      catchRecordReference: record.catchRecordReference,
      vessel,
      createdBySnapshot
    })
  )
}

/**
 * The empty gap counters a back-fill run reports: each counts records whose value could not be
 * recovered and was stored as `null` (never invented).
 */
export function createBackfillGaps() {
  return {
    displayNameUnresolved: 0,
    snapshotUnavailable: 0,
    submissionTimeUnknown: 0,
    receivedAtUnknown: 0,
    vesselSnapshotUnavailable: 0
  }
}

/**
 * Pure back-fill plan for one submitted record (PRD F-2.7 / C.4). Computes the `$set` that fills ONLY the
 * fields the record does not already have, so a value written by live code always wins, and the
 * `submissions[]` merge keeps every existing entry. Nothing here performs I/O or reads a clock.
 *
 * @param {Object} input
 * @param {object} input.record the stored catch record
 * @param {object|null} input.latestSnapshot the latest stored JSON snapshot (`null` when unavailable)
 * @param {Map<number, string>} input.submissionTimes submission number -> recorded submission time
 * @param {string|null} input.displayName the owner's display name, when resolved
 * @param {{ administrationSnapshot: string|null, adminPortSnapshot: object|null }|null} input.vesselAdditions
 * @param {ReturnType<typeof createBackfillGaps>} input.gaps updated in place
 * @returns {{ set: object }}
 */
export function planAdminMetadataBackfill({
  record,
  latestSnapshot,
  submissionTimes,
  displayName,
  vesselAdditions,
  gaps
}) {
  const set = {}

  const createdBySnapshot = planCreatedBy({ record, displayName, set, gaps })
  const channel = record.channel ?? CHANNELS.APP
  if (isMissing(record.channel)) {
    set.channel = channel
  }
  planReceivedAt({ record, submissionTimes, set, gaps })
  if (isMissing(record.retainedCatch)) {
    set.retainedCatch = latestSnapshot
      ? deriveRetainedCatch(latestSnapshot)
      : null
  }
  if (isMissing(record.lateSubmission)) {
    set.lateSubmission = false
  }
  const amendment = planAmendment({ record, displayName, set })
  planSubmissions({
    record,
    submissionTimes,
    displayName,
    channel,
    amendment,
    set,
    gaps
  })
  planVessel({ record, vesselAdditions, set, gaps })
  planSearchFields({ record, set, createdBySnapshot })
  set.adminMetadataVersion = ADMIN_METADATA_VERSION

  return { set }
}
