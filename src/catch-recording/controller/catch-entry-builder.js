import { deriveRetainedCatch } from '#/catch-recording/domain/record-metadata.js'
import {
  toCreatedByView,
  toGearView,
  toVesselView
} from './admin-catch-record-view.js'

/**
 * Builds the `catch-entries` read-model documents of one submitted version (Admin UI Support F-8.1,
 * F-8.3, F-8.4). Pure and deterministic: the same stored snapshot always yields the same entries, which is
 * what lets the rebuild script reproduce them from an artifact. Weights use the F-3.3 mapping shared with
 * the detail view; an unrecorded weight stays `null`.
 *
 * One entry per (gear, catch) of the snapshot. A gear with no recorded catch yields no entry, and species
 * not landed are not entries.
 */

function toPortView(port) {
  return port
    ? { code: port.codeSnapshot ?? null, name: port.nameSnapshot ?? null }
    : null
}

/** A stable, collision-free key for the (record, gear, catch) a document describes. */
export function buildCatchEntryId({ recordId, gearSequence, catchSequence }) {
  return `${recordId}:${gearSequence}:${catchSequence}`
}

function toTripPlaces(trip) {
  return {
    tripEndDate: trip?.dateEnded ?? null,
    departureDate: trip?.dateStarted ?? null,
    departurePort: toPortView(trip?.departurePort),
    returnPort: toPortView(trip?.returnPort)
  }
}

function toSubmissionContext(snapshot) {
  return {
    createdBy: toCreatedByView(snapshot.createdBySnapshot),
    createdAt: snapshot.createdAt ?? null,
    receivedAt: snapshot.receivedAt ?? null,
    channel: snapshot.channel ?? null,
    retainedCatch: deriveRetainedCatch(snapshot),
    numberOfSubmissions: snapshot.numberOfSubmissions ?? null,
    lateSubmission: snapshot.lateSubmission ?? false,
    amendmentReason: snapshot.amendment?.reason ?? null
  }
}

function buildTripContext({ recordId, reference, snapshot }) {
  const vessel = toVesselView(snapshot.vessel)

  return {
    recordId,
    reference,
    ...toTripPlaces(snapshot.trip),
    vessel: {
      id: vessel.id,
      name: vessel.name,
      pln: vessel.pln,
      rssNumber: vessel.rssNumber
    },
    adminPort: vessel.adminPort,
    ...toSubmissionContext(snapshot)
  }
}

/**
 * @param {Object} input
 * @param {string} input.recordId
 * @param {string} input.reference the Trip ID
 * @param {object} input.snapshot the submission's immutable stored canonical JSON (with its additive
 *   admin metadata: `numberOfSubmissions`, `lateSubmission`, `receivedAt`, `channel`, `amendment`)
 * @returns {Array<object>} the entries of that submission
 */
export function buildCatchEntries({ recordId, reference, snapshot }) {
  const tripContext = buildTripContext({ recordId, reference, snapshot })

  return (snapshot.gears ?? []).flatMap((association, index) => {
    const gearView = toGearView(association, index)

    return gearView.catches.map(({ species, ...weights }, catchIndex) => ({
      _id: buildCatchEntryId({
        recordId,
        gearSequence: gearView.sequence,
        catchSequence: catchIndex + 1
      }),
      ...tripContext,
      gearSequence: gearView.sequence,
      species,
      gear: gearView.gear,
      ...weights,
      gearMeasurements: gearView.measurements,
      statisticalRectangle: gearView.statisticalRectangle
    }))
  })
}
