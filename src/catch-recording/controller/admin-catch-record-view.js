import { deriveAdminDisplayStatus } from '#/catch-recording/domain/admin-display-status.js'
import { PERSISTED_STATUSES } from '#/catch-recording/domain/lifecycle-status.js'
import { deriveRetainedCatch } from '#/catch-recording/domain/record-metadata.js'

/**
 * Pure mappers from stored record data to the staff read models (Admin UI Support F-3). Presentation-free:
 * unrecorded values stay `null`, and nothing here reads or exposes any server-only field.
 */

export const ORIGINAL_SUBMISSION_NUMBER = 1

/** Weights are recorded to at most 3 decimal places; rounding removes binary floating-point noise. */
const WEIGHT_ROUNDING_FACTOR = 1000

export function toVesselView(vessel) {
  return {
    id: vessel?.id ?? null,
    name: vessel?.nameSnapshot ?? null,
    pln: vessel?.externalMarkSnapshot ?? null,
    rssNumber: vessel?.rssSnapshot ?? null,
    administration: vessel?.administrationSnapshot ?? null,
    adminPort: vessel?.adminPortSnapshot
      ? {
          code: vessel.adminPortSnapshot.code ?? null,
          name: vessel.adminPortSnapshot.name ?? null
        }
      : null
  }
}

export function toCreatedByView(createdBySnapshot) {
  return createdBySnapshot
    ? {
        userId: createdBySnapshot.userId ?? null,
        displayName: createdBySnapshot.displayName ?? null,
        vesselRole: createdBySnapshot.vesselRole ?? null
      }
    : null
}

/**
 * `amendmentInProgress`: the record is back in a draft that has already been submitted at least once.
 */
function isAmendmentInProgress({ status, numberOfSubmissions }) {
  return status === PERSISTED_STATUSES.DRAFT && numberOfSubmissions >= 1
}

/**
 * @param {object} row a stored list row (see `searchSubmittedCatchRecords`)
 */
export function toAdminSummary(row) {
  return {
    id: row.id,
    reference: row.catchRecordReference,
    tripStartDate: row.trip?.dateStarted ?? null,
    tripEndDate: row.trip?.dateEnded ?? null,
    vessel: toVesselView(row.vessel),
    createdBy: toCreatedByView(row.createdBySnapshot),
    retainedCatch: row.retainedCatch,
    displayStatus: deriveAdminDisplayStatus(row),
    lateSubmission: row.lateSubmission,
    channel: row.channel,
    createdAt: row.createdAt,
    receivedAt: row.receivedAt,
    submissionCount: row.numberOfSubmissions,
    amendmentInProgress: isAmendmentInProgress(row)
  }
}

/**
 * @param {{ rows: ReadonlyArray<object>, totalItems: number }} result
 * @param {{ page: number, pageSize: number }} paging
 */
export function toAdminPage({ rows, totalItems }, { page, pageSize }) {
  return {
    items: rows.map(toAdminSummary),
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize)
  }
}

/** Submission 1 is the original record; submission n > 1 is "Amendment (n-1)" (F-4.1). */
export function buildSubmissionLabel(number) {
  return number === ORIGINAL_SUBMISSION_NUMBER
    ? 'Original record'
    : `Amendment ${number - 1}`
}

function toMeasurementView(characteristic) {
  return {
    code: characteristic.characteristicId ?? null,
    label: characteristic.nameSnapshot ?? null,
    value: characteristic.value ?? null,
    unit: characteristic.unitSnapshot ?? null
  }
}

function sumRecordedWeights(weights) {
  const recorded = weights.filter((weight) => typeof weight === 'number')
  if (recorded.length === 0) {
    return null
  }

  const total = recorded.reduce((sum, weight) => sum + weight, 0)
  return Math.round(total * WEIGHT_ROUNDING_FACTOR) / WEIGHT_ROUNDING_FACTOR
}

/** F-3.3: the existing canonical weight fields mapped to the admin names, never changed in storage. */
function toCatchView(entry) {
  const retained = entry.weightAboveMinimumKg ?? null
  const belowMinimum = entry.weightBelowMinimumKg ?? null
  const discarded = entry.weightLegallyDiscardedKg ?? null

  return {
    species: {
      id: entry.id ?? null,
      name: entry.nameSnapshot ?? null,
      faoCode: entry.faoCodeSnapshot ?? null
    },
    weightKg: sumRecordedWeights([retained, belowMinimum, discarded]),
    retainedWeightKg: retained,
    belowMinimumSizeKg: belowMinimum,
    discardedKg: discarded
  }
}

export function toGearView(association, index) {
  return {
    sequence: index + 1,
    gear: {
      id: association.gear?.id ?? null,
      name: association.gear?.nameSnapshot ?? null,
      category: association.gear?.categorySnapshot ?? null
    },
    measurements: (association.characteristics ?? []).map(toMeasurementView),
    statisticalRectangle: association.statisticalArea?.codeSnapshot ?? null,
    catches: (association.speciesCaught ?? []).map(toCatchView)
  }
}

function toPortView(port) {
  return port ?? null
}

/** @param {object|null|undefined} amendment the stored amendment object */
export function toAmendmentView(amendment) {
  return amendment
    ? {
        reason: amendment.reason ?? null,
        amendedBy: amendment.amendedBy ?? null,
        amendedAt: amendment.amendedAt ?? null
      }
    : null
}

/**
 * The detail read model for one submission, built from that submission's immutable stored snapshot
 * (never current draft state, F-3.5); fields an older snapshot lacks are `null`.
 *
 * @param {Object} input
 * @param {object} input.catchRecord the current stored record (identity, status, version, counters)
 * @param {object} input.snapshot the selected submission's stored canonical JSON
 * @param {number} input.submissionNumber
 */
export function toAdminDetail({ catchRecord, snapshot, submissionNumber }) {
  const submissions = catchRecord.numberOfSubmissions

  return {
    id: catchRecord.id,
    reference: catchRecord.catchRecordReference,
    concurrencyVersion: catchRecord.version,
    selectedSubmission: {
      number: submissionNumber,
      label: buildSubmissionLabel(submissionNumber),
      isCurrent: submissionNumber === submissions,
      isOriginal: submissionNumber === ORIGINAL_SUBMISSION_NUMBER
    },
    displayStatus: deriveAdminDisplayStatus(catchRecord),
    lateSubmission: catchRecord.lateSubmission ?? false,
    amended: submissions > 1,
    amendment: toAmendmentView(snapshot.amendment ?? null),
    amendmentInProgress: isAmendmentInProgress(catchRecord),
    channel: snapshot.channel ?? null,
    ...toIdentityView(catchRecord, snapshot),
    ...toTripView(snapshot.trip),
    ...toSnapshotContentView(catchRecord, snapshot)
  }
}

function toIdentityView(catchRecord, snapshot) {
  return {
    createdBy: toCreatedByView(
      snapshot.createdBySnapshot ?? catchRecord.createdBySnapshot
    ),
    vessel: toVesselView(snapshot.vessel)
  }
}

function toSnapshotContentView(catchRecord, snapshot) {
  return {
    createdAt: snapshot.createdAt ?? catchRecord.createdAt ?? null,
    receivedAt: catchRecord.receivedAt ?? snapshot.receivedAt ?? null,
    retainedCatch: deriveRetainedCatch(snapshot),
    pairFishing: snapshot.pairFishing ?? null,
    gears: (snapshot.gears ?? []).map(toGearView),
    speciesNotLanded: (snapshot.speciesNotLanded ?? []).map(toCatchView)
  }
}

function toTripView(trip) {
  return {
    tripStartDate: trip?.dateStarted ?? null,
    tripEndDate: trip?.dateEnded ?? null,
    departurePort: toPortView(trip?.departurePort),
    returnPort: toPortView(trip?.returnPort)
  }
}
