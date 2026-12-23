import { ApplicationError } from '#/common/helpers/errors/application-error.js'
import {
  logDebug,
  logError,
  logInfo
} from '#/common/helpers/logging/trace-log.js'
import {
  resolveGear,
  resolveGearCharacteristic,
  resolveSpecies,
  resolvePort
} from '../reference-data/reference-resolvers.js'
import {
  findVesselProfile,
  addFavouriteId,
  removeFavouriteId
} from '../persistence/vessel-profile-persistence.js'
import {
  claimIdempotency,
  completeIdempotencyClaim,
  IDEMPOTENCY_CLAIM_OUTCOMES
} from '../persistence/catch-idempotency-persistence.js'
import { IDEMPOTENCY_OPERATION_SCOPES } from '../persistence/idempotency-operation-scope.js'
import { computeRequestFingerprint } from '../persistence/idempotency-fingerprint.js'
import {
  requireVesselId,
  trustedNowIso,
  enforceVesselProfileAccess
} from './vessel-profile-access.js'

const LOG_JOURNEY = 'VESSEL-PROFILE'
const LOG_ENTITY = 'FAVOURITES'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

function trace(log, fn, message, fields) {
  log({ journey: LOG_JOURNEY, entity: LOG_ENTITY, fn, message, ...fields })
}

/**
 * Step 39: vessel-scoped favourite gears/species/ports (`GET`/`POST`/`DELETE
 * /v1/vessels/{vesselId}/favourite-{gears|species|ports}[/{id}]`).
 *
 * One shared internal core (`listFavourites`/`addFavourite`/`removeFavourite`), parameterised by an
 * explicit, closed per-type configuration object — mirroring `reference-resolvers.js`'s
 * `resolveReference` core shared by `resolveGear`/`resolveSpecies`/`resolvePort`. Every exported function
 * is a thin, explicitly-named wrapper; there is no dynamic/generic `manageFavourite(type, ...)` entry
 * point.
 *
 * Favourites are returned and stored as stable reference IDs only — never a stored or re-resolved
 * snapshot (`docs/configuration-decisions.md` "Phase 9 decisions"). `$addToSet`/atomic-pull in
 * `vessel-profile-persistence.js` is the complete duplicate-prevention and idempotent-addition/safe-
 * removal mechanism; the optional `Idempotency-Key` header (reusing the already-approved `ADD_FAVOURITE`
 * scope) only additionally lets a retried request skip a redundant Reference Data Service call.
 *
 * A favourite gear may also carry saved measurements (`[{ characteristicId, value }]`): each is validated
 * against the gear's Reference Data Service measurements (it must belong to the gear and be in range),
 * exactly like a Catch Record gear characteristic, and is stored and returned as supplied - never a
 * snapshot. Supplying measurements replaces the gear's saved ones; omitting them leaves them unchanged.
 */

const GEAR_CONFIG = Object.freeze({
  field: 'favouriteGearIds',
  measurementsField: 'favouriteGearMeasurements',
  resolveReference: resolveGear,
  resourceLabel: 'gear',
  idempotencyResourceSuffix: 'gear'
})

const SPECIES_CONFIG = Object.freeze({
  field: 'favouriteSpeciesIds',
  resolveReference: resolveSpecies,
  resourceLabel: 'species',
  idempotencyResourceSuffix: 'species'
})

const PORT_CONFIG = Object.freeze({
  field: 'favouritePortIds',
  resolveReference: resolvePort,
  resourceLabel: 'port',
  idempotencyResourceSuffix: 'port'
})

function requireFavouriteId(id, resourceLabel) {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new ApplicationError({
      category: 'INVALID_REQUEST',
      code: 'FAVOURITE_ID_REQUIRED',
      message: `A ${resourceLabel} id is required.`
    })
  }
}

function invalidFavouriteSelectionError(resourceLabel, result) {
  return new ApplicationError({
    category: 'BUSINESS_VALIDATION_FAILURE',
    code: 'INVALID_FAVOURITE_SELECTION',
    message:
      result.issues[0]?.message ?? `The selected ${resourceLabel} is invalid.`,
    details: result.issues
  })
}

function favouritesResponse(profile, field, measurementsField) {
  return Object.freeze({
    vesselId: profile.vesselId,
    [field]: profile[field],
    ...(measurementsField && {
      [measurementsField]: profile[measurementsField]
    })
  })
}

/**
 * @param {ReadonlyArray<{ characteristicId: unknown, value: unknown }>} measurements
 * @param {object} resolvedGear the gear resolved from the Reference Data Service
 * @throws {ApplicationError} `BUSINESS_VALIDATION_FAILURE` aggregating every invalid measurement
 */
function assertValidMeasurements(measurements, resolvedGear) {
  const issues = measurements.flatMap(
    ({ characteristicId, value }, index) =>
      resolveGearCharacteristic({
        characteristicId,
        value,
        path: ['measurements', index],
        gear: resolvedGear
      }).result.issues
  )

  if (issues.length > 0) {
    throw new ApplicationError({
      category: 'BUSINESS_VALIDATION_FAILURE',
      code: 'INVALID_FAVOURITE_MEASUREMENTS',
      message: issues[0].message,
      details: issues
    })
  }
}

async function listFavourites({
  db,
  referenceDataClient,
  authenticationContext,
  vesselId,
  correlationId,
  field,
  measurementsField
}) {
  try {
    requireVesselId(vesselId)
    await enforceVesselProfileAccess({
      vesselId,
      referenceDataClient,
      authenticationContext,
      correlationId
    })

    const profile = await findVesselProfile(db, vesselId)

    trace(logDebug, 'listFavourites', SUCCESS, {
      data: { field, count: profile[field]?.length }
    })

    return favouritesResponse(profile, field, measurementsField)
  } catch (error) {
    trace(logError, 'listFavourites', FAILURE, { data: { field }, error })
    throw error
  }
}

async function claimFavouriteAddition({
  db,
  ownerUserId,
  vesselId,
  id,
  measurements,
  idempotencyKey,
  idempotencyResourceSuffix
}) {
  const fingerprint = computeRequestFingerprint({
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.ADD_FAVOURITE,
    idempotencyKey,
    allowedFields: ['vesselId', 'id', 'measurements'],
    semanticInput: {
      vesselId,
      id,
      ...(measurements !== undefined && { measurements })
    }
  })
  const resourceId = `${vesselId}:${idempotencyResourceSuffix}`

  const claim = await claimIdempotency(db, {
    ownerUserId,
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.ADD_FAVOURITE,
    idempotencyKey,
    resourceId,
    fingerprint
  })

  if (claim.outcome === IDEMPOTENCY_CLAIM_OUTCOMES.IN_PROGRESS) {
    throw new ApplicationError({
      category: 'IDEMPOTENCY_CONFLICT',
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      message: 'An identical request is already being processed.'
    })
  }

  return { fingerprint, resourceId, claim }
}

async function completeFavouriteAddition({
  db,
  ownerUserId,
  idempotencyKey,
  resourceId,
  fingerprint,
  id
}) {
  await completeIdempotencyClaim(db, {
    ownerUserId,
    operationScope: IDEMPOTENCY_OPERATION_SCOPES.ADD_FAVOURITE,
    idempotencyKey,
    resourceId,
    fingerprint,
    result: { id },
    allowedResultFields: ['id']
  })
}

/**
 * Validates the favourite reference and, when supplied, the favourite gear's measurements against it.
 */
async function assertValidSelection({
  resolveReference,
  id,
  measurements,
  resourceLabel,
  client,
  correlationId
}) {
  const { result, resolved } = await resolveReference({
    id,
    path: [resourceLabel],
    client,
    correlationId
  })

  if (!result.valid) {
    throw invalidFavouriteSelectionError(resourceLabel, result)
  }

  if (measurements !== undefined) {
    assertValidMeasurements(measurements, resolved)
  }
}

/**
 * Claims the optional `Idempotency-Key`. A replay's fingerprint (which includes the measurements)
 * matches an already-validated request, so reference validation can be skipped for it.
 *
 * @returns {Promise<{ idempotency: object|null, isReplay: boolean }>}
 */
async function startFavouriteIdempotency(input) {
  if (!input.idempotencyKey) {
    return { idempotency: null, isReplay: false }
  }

  const idempotency = await claimFavouriteAddition(input)
  return {
    idempotency,
    isReplay: idempotency.claim.outcome === IDEMPOTENCY_CLAIM_OUTCOMES.REPLAY
  }
}

async function finishFavouriteIdempotency({
  db,
  ownerUserId,
  idempotencyKey,
  idempotency,
  id
}) {
  if (idempotency?.claim.outcome !== IDEMPOTENCY_CLAIM_OUTCOMES.CLAIMED) {
    return
  }

  await completeFavouriteAddition({
    db,
    ownerUserId,
    idempotencyKey,
    resourceId: idempotency.resourceId,
    fingerprint: idempotency.fingerprint,
    id
  })
}

/**
 * Access check, optional idempotency claim, reference (and measurement) validation, then the atomic
 * persistence of one favourite addition.
 *
 * @returns {Promise<object>} the updated canonical vessel profile
 */
async function saveFavourite({
  db,
  referenceDataClient,
  authenticationContext,
  vesselId,
  id,
  measurements: suppliedMeasurements,
  idempotencyKey,
  correlationId,
  field,
  measurementsField,
  resolveReference,
  resourceLabel,
  idempotencyResourceSuffix
}) {
  requireVesselId(vesselId)
  requireFavouriteId(id, resourceLabel)
  await enforceVesselProfileAccess({
    vesselId,
    referenceDataClient,
    authenticationContext,
    correlationId
  })

  const ownerUserId = authenticationContext?.userId
  // Only favourite gears support measurements; for any other type this is `undefined` (none supplied).
  const measurements = measurementsField && suppliedMeasurements

  const { idempotency, isReplay } = await startFavouriteIdempotency({
    db,
    ownerUserId,
    vesselId,
    id,
    measurements,
    idempotencyKey,
    idempotencyResourceSuffix
  })

  if (!isReplay) {
    await assertValidSelection({
      resolveReference,
      id,
      measurements,
      resourceLabel,
      client: referenceDataClient,
      correlationId
    })
  }

  const profile = await addFavouriteId(db, {
    vesselId,
    field,
    id,
    actorUserId: ownerUserId,
    now: trustedNowIso(),
    measurements
  })

  await finishFavouriteIdempotency({
    db,
    ownerUserId,
    idempotencyKey,
    idempotency,
    id
  })

  return profile
}

async function addFavourite(input) {
  const { field, id, measurementsField } = input
  try {
    const profile = await saveFavourite(input)

    trace(logInfo, 'addFavourite', SUCCESS, { data: { field, id } })

    return favouritesResponse(profile, field, measurementsField)
  } catch (error) {
    trace(logError, 'addFavourite', FAILURE, { data: { field, id }, error })
    throw error
  }
}

async function removeFavourite({
  db,
  referenceDataClient,
  authenticationContext,
  vesselId,
  id,
  correlationId,
  field,
  resourceLabel
}) {
  try {
    requireVesselId(vesselId)
    requireFavouriteId(id, resourceLabel)
    await enforceVesselProfileAccess({
      vesselId,
      referenceDataClient,
      authenticationContext,
      correlationId
    })

    await removeFavouriteId(db, {
      vesselId,
      field,
      id,
      actorUserId: authenticationContext?.userId,
      now: trustedNowIso()
    })

    trace(logInfo, 'removeFavourite', SUCCESS, { data: { field, id } })
  } catch (error) {
    trace(logError, 'removeFavourite', FAILURE, { data: { field, id }, error })
    throw error
  }
}

export function listFavouriteGears(input) {
  return listFavourites({ ...input, ...GEAR_CONFIG })
}

export function addFavouriteGear(input) {
  return addFavourite({ ...input, id: input.gearId, ...GEAR_CONFIG })
}

export function removeFavouriteGear(input) {
  return removeFavourite({ ...input, id: input.gearId, ...GEAR_CONFIG })
}

export function listFavouriteSpecies(input) {
  return listFavourites({ ...input, ...SPECIES_CONFIG })
}

export function addFavouriteSpecies(input) {
  return addFavourite({ ...input, id: input.speciesId, ...SPECIES_CONFIG })
}

export function removeFavouriteSpecies(input) {
  return removeFavourite({ ...input, id: input.speciesId, ...SPECIES_CONFIG })
}

export function listFavouritePorts(input) {
  return listFavourites({ ...input, ...PORT_CONFIG })
}

export function addFavouritePort(input) {
  return addFavourite({ ...input, id: input.portId, ...PORT_CONFIG })
}

export function removeFavouritePort(input) {
  return removeFavourite({ ...input, id: input.portId, ...PORT_CONFIG })
}
