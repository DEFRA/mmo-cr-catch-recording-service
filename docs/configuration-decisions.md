# Configuration Decisions

> Produced by Phase 1, Step 04
> (`design/github-prompts/step-04-implement-required-configuration-contracts.md`). Records which
> configuration contracts are confirmed for this phase, and which are explicitly deferred — with the
> evidence and the step that will resolve each deferred item. No speculative value is introduced here;
> see [`docs/repository-context.md`](./repository-context.md) for the existing convict/configuration
> conventions this document follows.

## Confirmed: MongoDB connectivity

MongoDB connectivity is already fully configured and requires no change for Phase 1:

- `mongo.mongoUrl` (env `MONGO_URI`), validated by the repository's existing `mongo-uri` convict format
  (`src/common/helpers/convict/validate-mongo-uri.js`).
- `mongo.databaseName` (env `MONGO_DATABASE`).
- `mongo.mongoOptions.retryWrites` / `mongo.mongoOptions.readPreference` (env `MONGO_RETRY_WRITES` /
  `MONGO_READ_PREFERENCE`).

All defined in `src/config.js` and consumed by `src/plugins/mongodb.js`. No second MongoDB configuration
object is introduced, and no new MongoDB setting is required for the Catch Recording modules established
in Step 02, since none of them have executable persistence code yet.

## Confirmed: mandatory configuration fails safely

The existing convention — `config.validate({ allowed: 'strict' })` in `src/config.js` — already fails
fast and loud if a configuration value is missing, of the wrong shape, or an unrecognised key is present.
Phase 1 introduces no new configuration key, so there is nothing new that could fail unsafely; this
convention is simply confirmed as the one Catch Recording configuration must follow when a future step
adds a key.

## Deferred decisions

None of the following has an approved value anywhere in the approved plans, service design, or canonical
Catch Record object documents (confirmed by direct inspection, including a targeted search of
`design/architecture/canonical-catch-record-object.md` for limit/timeout/retention/URL-shaped terms, which
returned no matches). Introducing any of them now would mean inventing a business or operational decision,
which `design/github-prompts/step-04-implement-required-configuration-contracts.md` explicitly prohibits.
Each is resolved by its own later step, per
`design/plans/catch-recording-service-detailed-implementation-plan.md` §16 and
`design/architecture/catch-recording-service-design.md` §23 (both higher-precedence than this step's
broader framing).

| Deferred item                                                                                                                       | Resolved before                                                                                          | Notes                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Catch Record / history / idempotency-record collection names                                                                        | Phase 3 (`CatchPersistence`, Steps 09–12)                                                                | Repository convention keeps collection names as source-level constants (e.g. `'mongo-locks'`, `'example-data'` in `src/plugins/mongodb.js`), not convict configuration. They are introduced by the module that owns them, not Step 04, and only `CatchPersistence` owns Mongo collection access. |
| Idempotency record retention                                                                                                        | Step 12                                                                                                  | No retention period is approved anywhere.                                                                                                                                                                                                                                                        |
| Business timezone                                                                                                                   | Step 17                                                                                                  | Needed for friendly-reference generation; not needed by anything implemented in Phase 1.                                                                                                                                                                                                         |
| ~~Reference Data Service base URL, timeout, retry, service authentication~~                                                         | Resolved — see [Phase 4 decisions](#phase-4-decisions-steps-1316-trust-authorisation-and-reference-data) | No longer deferred; resolved before Step 15 implementation.                                                                                                                                                                                                                                      |
| ~~S3-compatible artifact storage (endpoint, region, bucket, credentials, path-style access)~~                                       | Resolved — see "Phase 8 decisions" → "Step 33" below                                                     | No longer deferred; resolved before Step 33 implementation.                                                                                                                                                                                                                                      |
| ~~PDF safety limits (max document size, max rendered text length, rendering timeout)~~                                              | Resolved — see "Phase 8 decisions" → "Step 33" below                                                     | No longer deferred; a pragmatic rendered-item bound (`maxPdfRenderedItems`) was approved — no document-size/rendering-timeout limit was found necessary (pdfkit generation is synchronous, bounded, and in-process).                                                                             |
| HTTP payload limits                                                                                                                 | Deferred — see below                                                                                     | See "Collection and payload limits" below.                                                                                                                                                                                                                                                       |
| Domain collection limits (gears per Catch Record, species per gear, catch details per species-gear, validation-detail output limit) | Phase 2 domain validation (from Step 07) / Phase 5 section saves                                         | No numeric value approved anywhere, including the canonical Catch Record object document.                                                                                                                                                                                                        |
| Paging limits (default/max page size)                                                                                               | The read-API phase that implements listing                                                               | No numeric value approved.                                                                                                                                                                                                                                                                       |
| ~~Trusted authentication settings (user-ID/role/scope claim names, issuer/audience, trusted headers)~~                              | Resolved — see [Phase 4 decisions](#phase-4-decisions-steps-1316-trust-authorisation-and-reference-data) | No longer deferred; resolved before Step 13 implementation. No gateway-injected claims are used — identity is established by validating the caller's bearer token against the Authentication Service directly.                                                                                   |

## Collection and payload limits — the one decision flagged as blocking Step 04 itself

Unlike every other row above, `design/plans/catch-recording-service-detailed-implementation-plan.md` §16
flags **"Final collection and payload limits"** as a decision required specifically **before Step 04**,
not before a later step. No numeric value for any HTTP payload limit or domain-collection limit appears
anywhere in the approved plans, service design, or canonical Catch Record object documents.

This was raised to the service owner during Step 04 (per the step prompt's Clarification Resolver / user-
escalation policy — inventing a number, or shipping a "mandatory, no default" contract that would break
today's local/test startup, were both rejected as unsafe). The owner's decision, recorded here:

> Defer entirely for Phase 1. No collection or payload-limit configuration is added. This remains an open
> decision for the phases that actually enforce it: domain validation (Phase 2, from Step 07) for the
> per-gear/per-species/per-catch-detail collection limits, and section-save/body-size enforcement
> (Phase 5 onward) for the payload byte limit; general listing/paging limits are resolved by whichever
> phase implements the read API.

No `server.payload.maxBytes` override, Joi array `.max()`, or paging default is introduced by Phase 1;
Hapi's own built-in default payload limit continues to apply implicitly until an approved number replaces
it.

## Phase 4 decisions (Steps 13–16): trust, authorisation, and reference data

> Recorded ahead of Step 13 implementation, after a risk-scoped research pass against this programme's own
> sibling repositories (`mmo-cr-reference-data-service`, `mmo-cr-authentication-service`) and user
> confirmation. These sibling services are part of the same replacement programme and are treated as
> direct, authoritative evidence — not external/third-party precedent. Every item below is a project
> decision, confirmed by the service owner; none is invented.

### Trusted authentication (Step 13)

> **Superseded and removed.** The Authentication Service based flow described here was replaced by Microsoft
> Entra External ID token validation and User Profile Service capability authorization (see
> [`entra-authentication.md`](./entra-authentication.md)). The `authentication.*` settings no longer exist.

The Authorisation Service does not yet have a confirmed real contract; a mock instance
(`mmo-cr-authentication-service`) currently authorises every request. Catch Recording integrates against
its real (mocked) HTTP contract directly, mirroring the already-implemented client in
`mmo-cr-reference-data-service` (`src/reference-data/validation/authentication/http-authentication-client.js`):

- `POST {AUTHENTICATION_SERVICE_URL}/validate`, header `Authorization: Bearer <token>` (the token forwarded
  from the caller), plus the existing `tracing.header` (`x-cdp-request-id`) correlation header.
- Success body: `{ actorId: string, permissions: string[] }`. `actorId` is the trusted user ID.
  `permissions` is used directly as the caller's approved scopes — there is **no separate "role" claim**;
  the design doc's "roles and scopes" language is resolved as a single flat `permissions`/scopes list, per
  owner confirmation.
- A missing token, an invalid/expired token, or an unavailable Authentication Service are all
  authentication failures mapped to the existing `AUTHENTICATION_FAILURE` category → `401`. No raw token,
  claim, or Authentication Service response body is logged or exposed publicly.
- Config: `authentication.baseUrl` (env `AUTHENTICATION_SERVICE_URL`), `authentication.timeoutMs`
  (env `AUTHENTICATION_SERVICE_TIMEOUT_MS`, default `2000`), `authentication.retryCount`
  (env `AUTHENTICATION_SERVICE_RETRY_COUNT`, default `1`), `authentication.retryDelayMs`
  (env `AUTHENTICATION_SERVICE_RETRY_DELAY_MS`, default `100`) — retrying only `502`/`503`/`504`.

### Resource authorisation (Step 14)

- **Vessel-permission source**: the Reference Data Service's own vessel endpoints —
  `GET /api/v1/reference-data/vessels` and `GET /api/v1/reference-data/vessels/{id}` — called with the
  caller's trusted context. The response is assumed already scoped to vessels that caller may access;
  vessel access is granted when the vessel ID is present in/returned by that user-scoped lookup.
- **Restricted completion permission**: no fixed role/scope name is hard-coded as a business rule. The
  completion endpoint requires an authenticated actor whose `permissions` includes the placeholder
  permission `catch-recording.complete` (named consistently with this programme's existing
  `reference-data.read`/`reference-data.write` convention). The real authorisation decision is delegated to
  the Authentication Service's response, so renaming this placeholder later is a one-constant change.

### Reference Data Service client (Step 15)

- **Endpoints**: `GET /api/v1/reference-data/{vessels,ports,species}/{id}` for vessels/ports/species
  (self-contained item responses). **Gears use the collection endpoint with an `ids` filter instead of
  the item endpoint** — `GET /api/v1/reference-data/gears?ids=<id>&includeInactive=true&view=mobile`
  (**Step 43 addendum**: `view=mobile` is now also sent — see below) — because a gear's
  `applicableCharacteristics[].characteristicId` only resolves to a name/unit via the **collection
  envelope's** top-level `characteristics[]` catalog, which the item endpoint (`/gears/{id}`) does not
  return (confirmed directly from the Reference Data Service's own controller: the item handler returns
  only the matched gear, never the collection-level catalog). `includeInactive=true` is required on this
  filtered-collection call so an inactive gear already referenced by a historical Catch Record remains
  resolvable by ID, matching the item endpoint's own behaviour for the other types. Plus **statistical
  areas** (added as an addendum after the detailed implementation plan's own decision list flagged "exact
  endpoint for statistical-area retrieval" as required before Step 15, which the original research pass
  missed): `GET /api/v1/reference-data/map/statistical-areas/{id}` only (the item lookup; Catch Recording
  never needs the bounded collection/search endpoint, since a statistical area is always resolved by the
  one stable ID the user already selected). No separate species-attributes endpoint exists or is called —
  species "attributes" are not a Reference Data Service concept at all (see below).
- **Request contract**: canonical representation only — **no `view` query parameter is ever sent**
  except for gears (**Step 43 addendum**: `getGearById` now sends `view=mobile` — see below). Supported
  query parameters: `ids` (comma-separated GUIDs, max 50), per-dataset exact filters, `includeInactive`
  (`true`/`false`, default `false`), `sort`, `offset`/`limit` (default 50 / max 500). The statistical-area
  item endpoint takes no query parameters.
- **Response contract**: the canonical collection-envelope schemas as implemented in
  `mmo-cr-reference-data-service` (`dataset, collectionId, schemaVersion, version, itemCount, items[]`),
  with dataset item shapes: vessel (`id, name, namePln, identifiers{cfr,uvi,mmsi,ircs,externalMark,
registrationNumber}, lengthOverallMetres, status, activeFrom, activeTo`), port (`id, code, name,
countryCode, coordinate, active`), species (`id, faoCode, scientificName, commonNames[], localNames[],
active`). **Gear (Step 43 addendum, superseding the original canonical-view description):** the
  canonical collection's top-level `characteristics[]` catalog stopped reliably resolving a gear's
  `applicableCharacteristics[].characteristicId` to a name/unit (confirmed empirically against the live
  Reference Data Service — a canonical `ids=`-filtered request returns only the matched gear item, with
  no `characteristics[]` catalog beside it, contradicting the documented contract). `getGearById` now
  requests the collection's `view=mobile` representation instead: item shape `{id, code, name, category:
{id,code,name}, pairFishing, requiredMeasurementIds[], variableMeasurementIds[]}`, joined by the client
  with the collection-level `measurements[{id,code,label,kind,unit,minimumValue,maximumValue}]` catalog
  into one resolved `characteristics[{characteristicId,required,name,unit,dataType,minValue,maxValue}]`
  array on the client's returned gear result (`required` is `true` for an id in
  `requiredMeasurementIds`, `false` for `variableMeasurementIds`; `name`←`label`, `dataType`←`kind`,
  `minValue`←`minimumValue`, `maxValue`←`maximumValue`) — `category` is not consumed (gear snapshots use
  only the gear's own code/name, never its category), mirroring the canonical view's unconsumed
  `categories[]` before it. The mobile `GearMobileItem` schema carries no `active` field at all (unlike
  vessel/port/species) and no equivalent of the former `fixed`/`vesselLengthApplicability` fields — both
  are dropped; nothing downstream ever consumed them. **Statistical area** uses a GeoJSON `Feature`
  shape, not the flat JSON item shape of the other three types. **Step 42 addendum (contract alignment):**
  the confirmed Reference Data Service contract now serves this dataset as the raw, unchanged upstream
  ArcGIS export — `{ type: 'Feature', properties: { OBJECTID, ICESNAME, sub_code, SOUTH, WEST, NORTH, EAST,
AREA_KM2, Shape_Leng, Shape_Area, ... }, geometry }` (no `Feature.id`, no `properties.id/code/name/
areaType/parentCode/parentName/centroid` — those fields no longer exist upstream). The path `{id}` is now
  the raw ArcGIS integer `OBJECTID`, not a GUID. The client (`statistical-areas-client.js`) still returns
  the same `{ id, code, name, areaKm2, geometry }` shape every caller already expects, sourced from the
  nearest equivalent raw field: `OBJECTID` → `id` (stringified), `sub_code` → `code`, `ICESNAME` → `name`,
  `AREA_KM2` → `areaKm2`. `geometry` is still read-but-unused (passed through opaquely); the former
  `areaType`/`parentCode`/`parentName`/`centroid` fields are dropped entirely — they had no consumer and
  no longer exist upstream.
- **Service-to-service authentication**: `Authorization: Bearer <token>`, validated by the same
  Authentication Service `/validate` contract as Step 13. **Addendum (resolving the token-issuance gap
  flagged in the original research):** Catch Recording presents its **own** configured service
  credential, not the inbound caller's bearer token — the step prompt explicitly discourages
  caller-token-forwarding "unless explicitly approved", and no such approval exists. The credential is a
  static, secret-sourced token (`referenceData.serviceToken`, never logged, never a placeholder default),
  matching the "shortest safe implementation" philosophy — no OAuth client-credentials dance or signed
  JWT is introduced without an approved requirement for one.
  **Superseded:** every Reference Data Service request now forwards the inbound caller's `Authorization`
  header unchanged (request-scoped `request.referenceDataClient`), so the Reference Data Service
  authenticates and authorises the same user. The token is never decoded, logged, cached or stored.
  `referenceData.serviceToken` is no longer used for outbound requests.
- **Timeout / retry**: `referenceData.timeoutMs` (env `REFERENCE_DATA_SERVICE_TIMEOUT_MS`, default `2000`),
  one bounded retry (`referenceData.retryCount` / `REFERENCE_DATA_SERVICE_RETRY_COUNT`, default `1`,
  `referenceData.retryDelayMs` / `REFERENCE_DATA_SERVICE_RETRY_DELAY_MS`, default `100`), retrying only
  transient `502`/`503`/`504` failures — never `4xx`.
- **Config**: `referenceData.baseUrl` (env `REFERENCE_DATA_SERVICE_URL`), `referenceData.serviceToken`
  (env `REFERENCE_DATA_SERVICE_TOKEN`, nullable, never defaulted to a non-null value), alongside the
  timeout/retry keys above.

### Reference validation and snapshot resolution (Step 16)

- **Active-selection semantics**: vessel — `status === 'active'` (string field); port/species — a
  boolean `active` field. A collection query defaults to active-only (`includeInactive=false`); a direct
  item-by-ID lookup always returns the item regardless of active state, so a historical/inactive reference
  already stored on a Catch Record can still be validated and re-displayed. **Statistical area has no
  active/inactive field at all** in the confirmed Reference Data Service schema — every statistical area
  returned by the item endpoint is treated as active; no active-selection rule is applied to this type.
  **Gear (Step 43 addendum):** active-selection is no longer checked at all (confirmed product decision)
  — the mobile `GearMobileItem` schema carries no `active` field.
- **Snapshot mapping** (canonical response field → approved `Snapshot` property in
  `canonical-catch-record-object.md`):
  - Vessel → `rssSnapshot` ← `identifiers.registrationNumber`; `nameSnapshot` ← `name`;
    `externalMarkSnapshot` ← `identifiers.externalMark`; `lengthOverallMetresSnapshot` ← `lengthOverallMetres`.
  - Departure/return port → `codeSnapshot` ← `code`; `nameSnapshot` ← `name`.
  - Gear → `codeSnapshot` ← `code`; `nameSnapshot` ← `name`.
  - Gear characteristic → `nameSnapshot` ← `name` (**Step 43 addendum:** sourced from the mobile
    `measurements[].label` field, not a `name` field — the mobile catalog has no `name` field at all);
    `unitSnapshot` ← `unit`.
  - Statistical area → `codeSnapshot` ← `code`; `nameSnapshot` ← `name` (the client's own resolved result,
    not the raw upstream field names — see the Step 42 addendum above: `code` is sourced from the raw
    `properties.sub_code`, `name` from `properties.ICESNAME`).
  - Species → `faoCodeSnapshot` ← `faoCode`; `nameSnapshot` ← the first `commonNames[]` entry, falling
    back to `scientificName` when no common name is present (no mobile-view display-name resolver is used
    for species).
- **Gear-characteristic numeric value range (Step 43 addendum):** a numeric `value` is range-checked
  against the resolved characteristic's own `minValue`/`maxValue` — `value >= (minValue ?? 0)` and, when
  `maxValue` is defined, `value <= maxValue`. A non-numeric `value` is never range-checked. A violation is
  a new `VALUE_OUT_OF_RANGE` validation code.
- Historical snapshots already stored on a Catch Record are never rewritten merely because current
  reference data changed or became inactive.

### Species weight fields — not Reference Data Service concepts (superseded by the Step 27 redesign)

Per `design/architecture/species-property-completion.md`, the per-species weight values
(`weightAboveMinimumKg`, `weightBelowMinimumKg`, `weightLegallyDiscardedKg`) are Catch Recording's own
captured data, not Reference Data Service reference data — there is no RDS endpoint for them and none is
called.

> **Superseded (Step 27 redesign):** the original small, fixed `catchDetails[].attributeId` catalogue
> (`LSC`/`BMS`/`DIS`) described here has been replaced by three fixed, optional weight fields directly on
> each species entry — see "Step 27 redesign: canonical species/landing model" below for the approved
> replacement shape and field names.

### Multi-gear completeness and domain progress (Step 26) — approved decisions

No approved document fully specified the exact per-gear completeness rules before this step, so the
following were confirmed by the service owner (Clarification Resolver escalation, Phase 6):

- **Required characteristics** — the Reference Data Service's gear catalogue `required` flag (and
  `vesselLengthApplicability`) exists only transiently during the Step 23 save-time resolution and is
  never persisted on the Catch Record. Re-fetching it during progress calculation would make completeness
  a live-dependency, non-deterministic function of the persisted record, which this step's own
  reliability requirements forbid ("evaluate the in-memory canonical record without unnecessary external
  calls"; "produce deterministic output for equivalent canonical input"). **Approved decision: Step 26
  stays a pure, synchronous, dependency-free function**, so it no longer evaluates characteristics: the
  original "at least one characteristic is supplied" bar made gears with no measurements at all (e.g.
  HMD, MIS, NK, RG) permanently incomplete, failing submission with 422. **The measurement check now
  lives in submission readiness (Step 32)**, which already resolves each gear from the Reference Data
  Service: a gear whose reference definition has measurements must have at least one supplied
  characteristic; a gear with none skips the check. `vesselLengthApplicability` is not evaluated.
- **Required catch details** — superseded by the Step 27 redesign (see below): completeness is now
  evaluated against the flat weight fields directly, not a `catchDetails[]` catalogue. **Approved
  decision (unchanged in substance): "at least one weight field present on at least one species entry for
  the gear" is the completeness bar** — no specific weight field is individually mandatory.
- **Empty/absent `gears` collection** — `allGearsComplete` is `false` whenever `gears` is empty or absent;
  it is never vacuously `true` merely because there is nothing to be incomplete. The canonical hierarchy
  requires one or more gears, so "no gears yet" is treated as incomplete.
- **`currentIncompleteGearAssociationId`** — returned only when exactly one gear is incomplete; `null`
  (never a guessed/priority-ordered value) when zero or more than one gear is incomplete. **Approved
  decision (service owner):** deciding which incomplete gear to address next, when more than one is
  incomplete, is the frontend's journey-sequencing concern, not a backend-invented priority rule — a
  "check your answers" page at the end of the journey is responsible for full-journey completeness, while
  the backend's role is only to confirm each individual part (each gear/section) is complete per request.
- **`submissionEligible`** — not composed by this step. It is not yet an approved field of the Step 22
  standard save-response contract, and prematurely claiming full submission eligibility while
  complete-record validation (Step 32) remains unevaluated would be incorrect.

### Step 27 redesign: canonical species/landing model — approved decisions

Mid-way through Step 27 ("landing intention and retained-catch consistency"), the service owner confirmed
that none of Step 27's prerequisite decisions (`landing.intention` allowed values, `retainedSpecies`
shape, `notLandingDetails` rules) had ever been approved anywhere in the repository — they were genuinely
undecided product questions, not an implementation gap. Rather than inventing values for an architecture
the service owner no longer wanted, the service owner replaced the entire `landing`/`retainedSpecies`
model with a new canonical shape (Clarification Resolver escalation, Phase 6). This fully supersedes
Steps 23–26's original `speciesCaught[].associationId`/`catchDetails[].attributeId` shape, which has been
reworked to match. The following were confirmed directly by the service owner:

- **`landing`/`retainedSpecies`/`notLandingDetails` are eliminated entirely.** There is no landing
  intention concept in the canonical contract. Step 27's actual remaining scope is "implement the
  `speciesNotLanded` root section", not "landing intention and retained-catch consistency" as originally
  titled.
- **Flat species-weight entry shape** replaces the old `{ associationId, species: { id, ... },
catchDetails: [{ attributeId, value, ... }] }` nesting. Both `gears[].speciesCaught[]` and the new
  root-level `speciesNotLanded[]` use the identical shape: `{ id, faoCodeSnapshot, nameSnapshot,
weightAboveMinimumKg?, weightBelowMinimumKg?, weightLegallyDiscardedKg?, weightPrecision? }`. A
  species' own authoritative `id` is its natural key — there is no separate species-level
  `associationId`, and no catch-detail attribute catalogue.
- **Weight values are numbers, never strings** — even though an early illustrative example used string
  values, the approved canonical type is `number | null`.
- **`weightPrecision` has exactly two approved values: `wholeNumber` and `oneDecimalPlace`.** No other
  value is approved, and there is no cross-validation between `weightPrecision` and the actual decimal
  places of a supplied weight value — it is a display hint only.
- **Species snapshot uses the approved slim convention** (`id` + `faoCodeSnapshot`/`nameSnapshot`), not
  the full Reference Data Service response shape (name/faoCode/scientificName/commonNames/localNames/
  isActive) shown in an early illustrative example — consistent with every other reference selection in
  this service (gear, statistical area, ports).
- **Root-level `speciesNotLanded` is the one approved exception to "no root-level species collection".**
  That architecture rule was always intended to apply only to **landed** species (`gears[].speciesCaught`,
  which must stay tied to the gear that caught it); species caught but not landed are trip-level by
  nature (not meaningfully tied to a single gear), so a root-level, trip-level collection is the correct
  shape for them. `speciesNotLanded` is independent of `gears` - the same species may appear in both
  collections, and no cross-reference check is applied between them.

## Phase 7 decisions (Steps 28–31): queries, synchronisation, and history

> Recorded ahead of implementation, after a Clarification Resolver pass against repository evidence
> (existing `listCatchRecordsByOwner`/`listCatchHistoryEventsForOwner` persistence primitives, the
> Step 22 standard save-response contract, the Step 11 expected-version/conflict contract, and
> `docs/adr/0001-flat-species-weight-entries-and-species-not-landed.md`) plus explicit user confirmation
> for the items no repository evidence could resolve.

- **Bounded-list page size (`GET /v1/catch-records` and `GET /v1/catch-records/{id}/history`)**: `limit`
  is an optional query parameter, default `20`, max `100` (the existing `MAX_LIST_LIMIT`/
  `MAX_HISTORY_LIST_LIMIT` technical ceilings). No offset/cursor paging is implemented — both existing
  persistence primitives only ever supported a bounded `limit`, and no approved document anywhere
  mandates multi-page client paging.
- **Listing filter**: only the persisted lifecycle `status` (`DRAFT`/`SUBMITTED`/`COMPLETE`) — no vessel
  or date filter, since neither has any approved evidence. No client-controlled sort parameter; the
  existing deterministic default order (`createdAt` descending, `_id` ascending tie-break) is used as-is.
- **Response envelopes**: the Step 28 list envelope is `{ items, limit, count }`; the Step 29 complete
  retrieval returns the full canonical record plus `{ displayStatus, sectionCompletion,
completedSections, incompleteSections, progress, submissionEligible }`; the Step 30 `PUT` success
  response reuses the existing Step 22 `buildStandardSaveResponse` shape unchanged; the Step 31 history
  envelope is `{ catchRecordId, status, displayStatus, version, hasUnsubmittedChanges,
numberOfSubmissions, events: [{ id, eventType, timestamp, actor, section?, submissionNumber? }] }`.
- **Step 30 maximum mobile payload size**: `1 MB` (`1,048,576` bytes), enforced via the route's
  `payload.maxBytes`. No earlier approved value existed anywhere (this was the one decision the Step 04
  plan explicitly flagged as blocking, then deferred — see above).
- **Step 30 idempotency**: not implemented. Optimistic concurrency (the existing expected-version
  contract) is sufficient; no approved mobile-retry requirement exists, matching the existing PATCH
  section-save precedent (also no idempotency).
- **Step 30 vessel inclusion**: `vessel` is part of the complete-replacement payload and is re-resolved/
  re-authorised on every `PUT` (`listAccessibleVesselIds` + `resolveVessel`, exactly as at draft
  creation) — `normaliseCatchRecord`'s approved client-owned section set already includes it; PATCH's
  narrower section allow-list does not make it immutable for a complete replacement.
- **Step 30 expected-version/conflict contract**: reuses the existing `If-Match` header
  (`/^[1-9]\d*$/`) and the existing `VERSION_CONFLICT`/`CATCH_RECORD_VERSION_CONFLICT` (HTTP 409)
  contract unchanged — no new header or status code.
- **Step 30 lifecycle protection**: only a `status = DRAFT` record (never-submitted or amended) may be
  replaced, enforced atomically inside the same compare-and-update predicate as the expected-version
  check (mirrors Step 19's `deleteEligibleDraftForOwner`). `SUBMITTED`/`COMPLETE` are rejected with
  `INVALID_LIFECYCLE_TRANSITION` — Step 37's edit-start (Phase 8, not yet implemented) remains the only
  approved way back to `DRAFT`.
- **Step 30 reconciliation scope**: the step prompt's "landing"/"retained-catch" language predates
  ADR 0001. The current canonical contract has no separate landing/retained-catch structure — Step 30
  reconciles exactly `gears[].speciesCaught[]` (per gear, via the existing Step 23/25/27 resolution
  pipeline) and root-level `speciesNotLanded[]`; no new reconciliation concept is introduced.
- **Step 30 business validation**: reuses the existing per-section validators
  (`validateTrip`/`validatePairFishing`/`validateGears`/`validateSpeciesNotLanded`) — the same ones the
  existing PATCH pipeline already dispatches — rather than the aggregate `validateCatchRecord`/
  `validateStructure`. Discovered during implementation: `validateStructure`'s gear-structure rule
  requires `associationId` on every gear unconditionally, which is correct for an already-_reconciled_
  persisted canonical record (what Step 32 will validate) but wrong for a pre-reconciliation payload that
  may legitimately add a brand-new gear with no client-supplied `associationId` yet (exactly as the
  existing PATCH `gears` section already permits).
- **Step 30/31 history event**: one new, distinct event type, `COMPLETE_REPLACEMENT_SAVED`, added to the
  existing closed nine-type catalogue (`CATCH_HISTORY_EVENT_TYPES`) — no existing type unambiguously
  represented "every client-owned section replaced in one atomic write". No section/submission-number
  metadata applies to a whole-object replacement, so none is attached.
- **Step 31 public event types/actor representation**: the existing stable internal `eventType` strings
  are exposed as-is (no internal/public translation table — mirrors how persisted lifecycle `status` is
  already exposed directly). The trusted `actorUserId` is exposed directly as `actor` (a single-actor-
  per-record system; no pseudonymisation or categorisation is invented).

## Phase 8 decisions (Steps 32-38): submission, artifacts, completion, and amendment

> Recorded ahead of/during implementation. Most Phase 8 contract decisions were already evidenced by
> infrastructure built ahead of this phase (the lifecycle-transition domain policies, idempotency
> operation scopes, history event types, and resource-authorisation policies all already existed with
> Phase 8 in mind) — only genuinely open items required a fresh decision.

### Step 32: complete-validation

- **No optional `POST /v1/catch-records/{catchRecordId}/validation` endpoint.** The approved condition
  for adding it ("an authoritative UI requirement confirms a need to validate without submitting") has no
  supporting evidence anywhere in the repository — the same absence-of-evidence reasoning already applied
  to deferring `submissionEligible` composition in Step 26. The reusable `validateSubmissionReadiness`
  capability is implemented in full and ready for Steps 34/38 to call; it is simply not independently
  exposed over HTTP.
- **Gear completeness is a mandatory dimension of complete-validation**, reusing Step 26's `isGearComplete`
  bar unchanged (not re-implemented) — an in-progress gear that is valid for an ordinary section save
  must still fail complete-validation.
- **Landing intention / retained-catch consistency**: the step prompt's original language is superseded
  by the Step 27 redesign (`docs/adr/0001-flat-species-weight-entries-and-species-not-landed.md`) — there
  is no landing-intention concept in the canonical contract. Complete-validation instead revalidates every
  `gears[].speciesCaught[]` and root-level `speciesNotLanded[]` entry's reference validity; no
  landing/retained-catch cross-check is invented.
- **Reference-data revalidation scope**: vessel, departure/return ports, each gear, each gear's
  statistical area, and every species entry (`speciesCaught` and `speciesNotLanded`) are revalidated for
  existence and current active-selection. Gear-characteristic, gear↔area, and gear↔species _relationship_
  revalidation is not attempted — the same recorded Step 16 gap (neither schema carries a gear-reference
  field).

### Step 33: immutable JSON and PDF artifact capabilities

No approved value existed anywhere for any of the following (`docs/configuration-decisions.md` already
flagged all of them as deferred to this step). Resolved pragmatically for a greenfield service with no
production traffic yet, documented here as decisions rather than invented silently:

- **Storage SDK**: `@aws-sdk/client-s3` — consistent with the pre-existing (previously unused)
  `@aws-sdk/credential-providers` dependency already in `package.json`, and the only AWS-maintained S3
  client compatible with the local `floci` emulator already provisioned in `compose.yml`.
- **PDF library**: `pdfkit` — a pure-JS, no-native-binary, no-browser-automation dependency, consistent
  with this repository's existing dependency-minimalism (no Puppeteer/Chromium or similar heavyweight
  rendering engine is introduced).
- **Deterministic key structure**:
  `catch-records/{catchRecordId}/submissions/{submissionNumber}/{snapshot.json|receipt.pdf}` — server
  generated from a validated `(catchRecordId, submissionNumber, type)` triple only.
- **Immutability mechanism**: a pre-write `HeadObject` existence check plus checksum comparison (see
  `docs/catch-recording-artifacts.md`), explicitly documented as a local-development/early-production
  substitute for true conditional-write/object-lock immutability — not claimed as distributed-transaction
  safety.
- **Artifact integrity metadata**: a SHA-256 hex checksum (Node's built-in `crypto`, the same primitive
  `idempotency-fingerprint.js` already uses) plus content type and content length — never the artifact
  body itself.
- **PDF accessibility**: best-effort only (document title/language metadata, native selectable/searchable
  text, logical reading order). Full tagged-PDF/PDF-UA structure-tree conformance is explicitly **not**
  implemented or claimed, since no approved conformance target exists anywhere in the repository and
  `pdfkit` cannot produce a genuine structure tree without one being deliberately built.
- **Artifact retention**: no retention/deletion/archival behaviour is implemented — no approved
  requirement exists for any of it.
- **Credentials**: none configured by this service directly — the AWS SDK's own default credential
  provider chain is used unchanged (env vars locally via `compose/aws.env`, an IAM task role in deployed
  CDP environments).

### Step 34: idempotent submission

- **Idempotency-Key is optional**, not mandatory — extends the Step 18 draft-creation precedent
  unchanged (applied only when the caller supplies one).
- **Idempotency replay is checked before lifecycle eligibility** (not after) — a retried request whose
  first attempt already succeeded would otherwise fail the lifecycle check (record no longer `DRAFT`)
  before ever reaching the stored replay result.
- **One atomic persistence primitive (`applySubmission`) serves both first submission and resubmission**
  — both source states are persisted `DRAFT`, so the same predicate (`status: DRAFT` alongside
  id/owner/version) safely gates both, mirroring `applyCompleteReplacement`'s established pattern. The
  caller (not the primitive) decides which lifecycle policy accepted the request and which history event
  type to append.
- **Deterministic recovery is implemented via a check-existing-JSON-artifact-first strategy** (see
  `docs/catch-recording-submission.md`) - this is the one piece of behaviour genuinely new to this step,
  since Step 33's immutability mechanism alone does not explain how a _retried_ request produces
  byte-identical content to reuse. No durable submission-operation record is introduced — evidence does
  not yet show the deterministic mechanism is insufficient.
- **PDF determinism for recovery**: `PDFGenerator` fixes the embedded PDF `CreationDate` metadata field
  from the snapshot's own `submittedAt` (never wall-clock `new Date()`), so regenerating a PDF from an
  identical (possibly recovered) snapshot produces byte-identical output — required for the recovery
  path's artifact-reuse check to succeed rather than raising a false integrity conflict.
- **Submission response** extends the existing `buildStandardSaveResponse` shape with `submittedAt`,
  `submittedBy`, and the complete `artifacts` array — no new, incompatible response shape.
- **Artifact-key safety guard relaxed from strict-UUID to a general safe-bounded-identifier pattern**
  (`^[0-9a-zA-Z_-]{1,100}$`): no other boundary in this service (Joi route-parameter validation, Mongo
  `_id`) actually requires `catchRecordId` to be UUID-shaped specifically — only that it be safe to place
  inside an object-storage key (no path separators, no dot-segments). Assuming UUID shape was an
  unevidenced, unnecessarily narrow constraint.

### Step 35: submission artifact listing and retrieval

- **Public artifact-type values are `json`/`pdf`** (not the persisted `JSON_SNAPSHOT`/`PDF_RECEIPT`
  values) — a closed, explicit, case-sensitive mapping (`artifact-keys.js`), consistent with REST
  convention and avoiding exposure of internal persisted enum values over HTTP.
- **Listing response fields**: `submissionNumber` plus, per artifact, `type`/`contentType`/
  `contentLength`/`checksum` — no presigned URL or `_links` field (no evidence anywhere approves backend-
  generated links).
- **Buffered, not streamed, retrieval** — no evidence anywhere in the repository suggests artifact sizes
  large enough to need streaming (JSON snapshots and single-page PDF receipts are inherently small).
- **`Content-Disposition: attachment`** for both JSON and PDF — treated uniformly as downloadable
  evidence rather than browser-rendered content, avoiding inconsistent per-browser inline-rendering
  behaviour for JSON.
- **Filename convention**: `{catchRecordReference}-submission-{submissionNumber}.{json|pdf}`, generated
  entirely server-side.

### Step 36: restricted completion

> **Removed.** The `POST /v1/catch-records/{catchRecordId}/completion` endpoint, its controller and its
> scope-based `completion-policy.js` were removed as deprecated (Entra Step 10, on the product owner's
> instruction). The decisions below are retained only as history; `applyCompletion` and
> `findCatchRecordById` remain in the persistence layer with no caller.

- **Completion permission**: already resolved before Phase 8 — the exact `catch-recording.complete`
  scope (`completion-policy.js`, confirmed in `docs/catch-recording-authorisation.md`'s Phase 4
  decisions). No new permission name is invented.
- **No completion evidence or request payload** — no approved requirement exists for either; only the
  existing lifecycle precondition (`SUBMITTED`) gates the transition.
- **Idempotency-Key is optional**, scoped by the completing administrator's own identity (not the
  record's owner, since completion has no owner concept) — extends the same optional-header pattern used
  throughout Phase 8.
- **A new, not-owner-scoped persistence primitive (`applyCompletion`) and read (`findCatchRecordById`)**
  were introduced specifically for this step — every other `CatchPersistence` primitive is owner-scoped,
  but completion is deliberately exempt per the approved Phase 4 decision that completion is "purely
  permission-gated".
- **Response** extends `buildStandardSaveResponse` with `completedAt`/`completedBy` — no new,
  incompatible shape.

### Step 37: edit-start amendment reason

- **No amendment-reason request field.** Zero evidence of this field exists anywhere in the canonical
  contract, the domain lifecycle policies (`buildEditStartFacts` takes no `reason` parameter), or any
  approved document. Edit-start is implemented as a no-request-body `POST`, consistent with "do not invent
  a reason field or validation limits".
- **Eligible source states**: both `SUBMITTED` and `COMPLETE` (confirmed by the pre-existing
  `canStartEdit` domain policy, built ahead of this step) — an already-`DRAFT` record is not eligible.
  Both share identical authorisation/evidence/history treatment; no divergent behaviour between the two
  source states is approved anywhere.
- **Idempotency-Key is optional**, owner-scoped — the same pattern as submission.
- **Response reuses the unmodified standard save response** — `hasUnsubmittedChanges` and
  `numberOfSubmissions` are already present via its existing `progress` field, so no response-shape
  extension was needed.

### Step 38: amendment saves and resubmission

- **No new endpoints** — amendment saves reuse the existing generic section `PATCH`; resubmission reuses
  the existing `POST .../submission` (Step 34's `submitCatchRecord` already handled resubmission; no
  change was needed there).
- **`applySectionUpdate` gains a `status: DRAFT` predicate condition** (previously absent) — discovered
  during this step that nothing prevented a section `PATCH` from applying directly to a
  `SUBMITTED`/`COMPLETE` record, bypassing edit-start. This is a scoped, tightly-coupled fix: Step 38's
  own "preservation of DRAFT" requirement cannot hold unless `PATCH` actually enforces it.
- **Amendment-save history event type is derived from the already-returned updated document** (an
  amended draft check on the post-update record), not a separate pre-read — `applySectionUpdate` never
  touches `numberOfSubmissions`, so this is equivalent and avoids an extra database read per section
  save.

## Phase 9 decisions (Step 39): vessel favourites and skippers

No authoritative document anywhere (the detailed plan, phase plan, or design document) defines a skipper
field schema, skipper update requirement, vessel-profile retention policy, favourite/skipper add-remove
response contract, or skipper duplicate rule — each was listed as a decision required before Step 39 and
remained unresolved until now. Resolved with the user as follows:

- **Skipper field schema**: server-generated `id` (never client-supplied); required `name`; optional
  `phoneNumber`; optional `email`. No licence/registration field. Internal-only audit metadata
  (`createdAt`/`createdBy`/`updatedAt`/`updatedBy`) is never exposed in a response — only `id`, `name`,
  `phoneNumber`, `email`.
- **Skipper update**: not implemented — resolved from evidence (no authoritative UI contract confirms it
  anywhere); list/add/remove only.
- **Vessel-profile retention**: retained indefinitely, including when every favourite/skipper has been
  removed (an empty profile document is never deleted). No TTL. No automatic purge when the authoritative
  vessel becomes inactive or a caller loses vessel access.
- **Favourite response contract**: stable reference IDs only — resolved from evidence (the approved
  conceptual profile is `favourite*Ids` arrays; no stored or live-resolved snapshot is approved anywhere).
  **Extended (service-owner request):** a favourite gear may also save measurements
  (`favouriteGearMeasurements: { [gearId]: [{ characteristicId, value }] }`), validated against the gear's
  Reference Data Service measurements on add and stored/returned as supplied — still no snapshot.
- **Favourite/skipper add contract**: the reference ID (or skipper object) is supplied in the payload, not
  the path. `200 OK`; the response body is the full current favourite/skipper list for that one resource
  type on that vessel. Idempotent — repeating an add with a duplicate ID/name returns the same `200`
  representation, never an error.
- **Favourite/skipper remove contract**: `204 No Content` for both first and repeated removal — an
  already-absent favourite/skipper is a safe no-op, never an error. The profile document is never deleted
  by a removal (ties to the retention decision above).
- **Skipper duplicate semantics**: case-insensitive, trimmed exact `name` match within the same vessel
  only — no fuzzy matching, no cross-vessel matching, no external/global identity.
- **Idempotency-Key is optional** on every add endpoint — resolved from evidence: `ADD_FAVOURITE`/
  `ADD_SKIPPER` are already-approved idempotency scopes (`idempotency-operation-scope.js`, Step 12 plan
  §5.2), extending the same optional-header pattern used throughout the service (Step 18 draft creation
  onward). The persistence layer's atomic `$addToSet`/dedupe-`$push` is the complete duplicate-prevention
  and idempotent-addition mechanism regardless of whether a key is supplied; the key's only additional
  effect is letting a retried favourite-add skip a redundant Reference Data Service lookup.
- **Authentication**: out of scope for this phase's decisions — the existing mock Authentication Service
  (Step 13) already trusts/authorises every request; Step 39 introduces no new authentication mechanics.

## Entra External ID and authorization configuration (Entra Step 01)

> Configuration contracts only. The runtime does **not** yet validate Entra tokens, call the User Profile
> Service or evaluate capabilities — those are later Entra implementation steps. The existing
> The legacy Authentication Service flow has since been removed.

Defined in `src/config.js`; validated at startup by
`src/common/helpers/convict/validate-entra-authorization-config.js`. Error messages name the invalid field
and never echo configured values.

| Property                                                | Environment variable                                         | Required   | Unit / notes                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entra.userIssuer`                                      | `ENTRA_USER_ISSUER`                                          | Yes\*      | Customer (fisher) tenant exact `iss`; absolute URL; wildcards rejected. Falls back to `ENTRA_ISSUER`                                                 |
| `entra.userAudience`                                    | `ENTRA_USER_AUDIENCE`                                        | Yes\*      | Customer tenant exact `aud`; wildcards rejected. Falls back to `ENTRA_AUDIENCE`                                                                      |
| `entra.userOidcMetadataUrl`                             | `ENTRA_USER_OIDC_METADATA_URL`                               | Yes\*      | Customer tenant OIDC discovery URL. Falls back to `ENTRA_OIDC_METADATA_URL`                                                                          |
| `entra.staffIssuer`                                     | `ENTRA_STAFF_ISSUER`                                         | No†        | Workforce (staff) tenant exact `iss`; must differ from the customer issuer                                                                           |
| `entra.staffAudience`                                   | `ENTRA_STAFF_AUDIENCE`                                       | No†        | Workforce tenant exact `aud`; wildcards rejected                                                                                                     |
| `entra.staffOidcMetadataUrl`                            | `ENTRA_STAFF_OIDC_METADATA_URL`                              | No†        | Workforce tenant OIDC discovery URL                                                                                                                  |
| `entra.issuer`                                          | `ENTRA_ISSUER`                                               | Deprecated | Fallback for `ENTRA_USER_ISSUER` for one release                                                                                                     |
| `entra.audience`                                        | `ENTRA_AUDIENCE`                                             | Deprecated | Fallback for `ENTRA_USER_AUDIENCE` for one release                                                                                                   |
| `entra.oidcMetadataUrl`                                 | `ENTRA_OIDC_METADATA_URL`                                    | Deprecated | Fallback for `ENTRA_USER_OIDC_METADATA_URL` for one release                                                                                          |
| `adminRoutes.enabled`                                   | `ADMIN_ROUTES_ENABLED`                                       | No         | Boolean, default `false`; roll-back switch for the `/v1/admin` routes (consumed when they are registered)                                            |
| `adminRoutes.facetCacheTtlSeconds`                      | `ADMIN_FACET_CACHE_TTL_SECONDS`                              | No         | Non-negative integer seconds, default `300`; in-process cache lifetime of the catch-entry filter vocabularies                                        |
| `adminRoutes.exportMaxRows`                             | `EXPORT_MAX_ROWS`                                            | No         | Non-negative integer, default `50000`; most rows a staff CSV export may hold (over it: `422 EXPORT_TOO_LARGE`)                                       |
| `audit.outboxEnabled`                                   | `AUDIT_OUTBOX_ENABLED`                                       | No         | Boolean, default `false`; turns on audit event emission (outbox writes and relay). Keep `false` until the User Profile Service audit endpoint exists |
| `audit.relayPollIntervalMs`                             | `AUDIT_RELAY_POLL_INTERVAL_MS`                               | No         | Non-negative integer, default `5000`; how often the relay looks for due events                                                                       |
| `audit.relayBatchSize`                                  | `AUDIT_RELAY_BATCH_SIZE`                                     | No         | Non-negative integer, default `100`; events per delivery request (downstream limit 500)                                                              |
| `audit.relayRequestTimeoutMs`                           | `AUDIT_RELAY_REQUEST_TIMEOUT_MS`                             | No         | Non-negative integer, default `5000`; timeout of one delivery request                                                                                |
| `audit.relayBackoffBaseMs`                              | `AUDIT_RELAY_BACKOFF_BASE_MS`                                | No         | Non-negative integer, default `5000`; first retry delay, doubled on each further failure                                                             |
| `audit.relayBackoffMaxMs`                               | `AUDIT_RELAY_BACKOFF_MAX_MS`                                 | No         | Non-negative integer, default `300000`; longest retry delay                                                                                          |
| `audit.alertOldestPendingMinutes`                       | `AUDIT_ALERT_OLDEST_PENDING_MINUTES`                         | No         | Non-negative integer, default `15`; an undelivered event older than this raises the outbox alert                                                     |
| `authorization.userProfileBaseUrl`                      | `USER_PROFILE_SERVICE_URL`                                   | No         | Base URL of the User Profile Service for display-name lookup (migration) and audit relay; https required                                             |
| `authorization.userProfileServiceToken`                 | `USER_PROFILE_SERVICE_TOKEN`                                 | No         | Sensitive service bearer token for the lookups above; never logged                                                                                   |
| `migration.referenceDataBearerToken`                    | `BACKFILL_REFERENCE_DATA_BEARER_TOKEN`                       | No         | Sensitive bearer token used only by the migration scripts to read vessel admin ports; never logged                                                   |
| `entra.allowedAlgorithms`                               | `ENTRA_ALLOWED_ALGORITHMS`                                   | No         | Comma-separated allow-list; default and only supported value `RS256`                                                                                 |
| `entra.userIdClaim`                                     | `ENTRA_USER_ID_CLAIM`                                        | Yes        | Single claim name (for example `oid`); no fallback claim                                                                                             |
| `entra.staffRolesClaim`                                 | `ENTRA_STAFF_ROLES_CLAIM`                                    | No         | Default `roles`; claim of a validated staff token holding plain role ids; staff roles are not read from the User Profile Service (ADR 0006)          |
| `entra.metadataRefreshIntervalSeconds`                  | `ENTRA_METADATA_REFRESH_INTERVAL_SECONDS`                    | Yes        | Seconds; normal metadata/JWKS refresh policy                                                                                                         |
| `entra.minimumRefreshIntervalSeconds`                   | `ENTRA_MINIMUM_REFRESH_INTERVAL_SECONDS`                     | Yes        | Seconds; minimum gap between refresh attempts; must not exceed the refresh interval                                                                  |
| `entra.requestTimeoutMs`                                | `ENTRA_REQUEST_TIMEOUT_MS`                                   | Yes        | Milliseconds; OIDC metadata and JWKS requests                                                                                                        |
| `authorization.serviceId`                               | `AUTHORIZATION_SERVICE_ID`                                   | No         | Default `catch-recording`; lower-case kebab-case                                                                                                     |
| `authorization.userRolesUrlTemplate`                    | `AUTHORIZATION_USER_ROLES_URL_TEMPLATE`                      | Yes        | Must contain `{entraObjectId}` exactly once, in the URL path                                                                                         |
| `authorization.roleDefinitionsUrl`                      | `AUTHORIZATION_ROLE_DEFINITIONS_URL`                         | Yes        | Must end with `/roles-definitions/services/<serviceId>`                                                                                              |
| `authorization.userRoleCacheTtlSeconds`                 | `AUTHORIZATION_USER_ROLE_CACHE_TTL_SECONDS`                  | No         | Seconds; default `300` (approved initial value); an expired entry is never used                                                                      |
| `authorization.userRoleCacheMaximumEntries`             | `AUTHORIZATION_USER_ROLE_CACHE_MAXIMUM_ENTRIES`              | Yes        | Entries; bounds the user-role cache                                                                                                                  |
| `authorization.roleDefinitionsCacheTtlSeconds`          | `AUTHORIZATION_ROLE_DEFINITIONS_CACHE_TTL_SECONDS`           | Yes        | Seconds a snapshot is fresh                                                                                                                          |
| `authorization.roleDefinitionsCacheMaximumStaleSeconds` | `AUTHORIZATION_ROLE_DEFINITIONS_CACHE_MAXIMUM_STALE_SECONDS` | Yes        | Seconds of **additional** use after the snapshot stops being fresh (total usable age = TTL + this value)                                             |
| `authorization.userProfileRequestTimeoutMs`             | `USER_PROFILE_SERVICE_TIMEOUT_MS`                            | No         | Milliseconds; default `2000` (mirrors the existing HTTP client policy)                                                                               |
| `authorization.userProfileRetryCount`                   | `USER_PROFILE_SERVICE_RETRY_COUNT`                           | No         | Bounded transient (502/503/504) retries; default `1`; `0` disables retries                                                                           |
| `authorization.userProfileRetryDelayMs`                 | `USER_PROFILE_SERVICE_RETRY_DELAY_MS`                        | No         | Milliseconds between retries; default `100`                                                                                                          |

\* The customer tenant is required, set either through the `ENTRA_USER_*` names or the deprecated `ENTRA_*` names
(a set `ENTRA_USER_*` value wins per value).

† The staff tenant is optional but never partial: set all three `ENTRA_STAFF_*` values or none. With none set, staff
access is disabled and every admin route returns `401`. Startup fails for a partial staff set, an incomplete
customer tenant, or the same issuer used for both kinds (ADR 0002). Both tenants share `ENTRA_ALLOWED_ALGORITHMS`,
`ENTRA_USER_ID_CLAIM`, the refresh intervals and `ENTRA_REQUEST_TIMEOUT_MS`.

Decisions recorded:

- **No insecure defaults.** Issuer, audience, metadata URL, user-identifier claim, both User Profile Service
  URLs and every unapproved numeric value (cache size, role-definition TTL/maximum stale, refresh
  controls) have no default outside tests. `NODE_ENV=test` supplies clearly synthetic `.invalid` values so
  tests start with a complete configuration.
- **Fail fast.** Startup fails when the group is incomplete or invalid in any non-local runtime
  (`ENVIRONMENT` other than `local`, or `NODE_ENV=production`), and when a local runtime sets only part of
  the group. A fully unset group is tolerated only for local development, preserving the existing
  convention that local startup is not blocked while the runtime does not yet depend on these values.
- **HTTPS.** URLs must be `https` (no embedded credentials or fragments); `http` is accepted only for a
  local runtime.
- **Maximum stale semantics.** `roleDefinitionsCacheMaximumStaleSeconds` is the extra window _after_ the
  TTL, not a total age. Both must be positive integers. The user-role cache has no stale window.
- Initial values for the approved-but-unspecified numbers (cache size, role-definition TTL/maximum stale,
  refresh intervals) must be supplied by the Identity/DevOps owners per environment; `.env.example` values
  are illustrative only.
- The mock User Profile Service needs no authentication at this stage; production service-to-service
  authentication remains a future production concern.

## Admin UI Support metadata configuration (Step 03)

- `CHANNEL_CLIENT_MAP` (JSON object, default `{}`) maps a validated client registration id (`azp`, falling back
  to `appid`, from the access token) to the channels that client may use, for example
  `{"<client-id>": {"permitted": ["web"], "default": "web"}}`. The channel is never taken from the request
  alone: a client may request only a permitted channel (otherwise 422 `CHANNEL_NOT_PERMITTED`), and an unmapped
  client defaults to `app` only. Validated at start-up; a malformed map prevents start.
- `LATE_SUBMISSION_THRESHOLD_DAYS` (non-negative integer, default unset). A record is late when its first
  submission is more than this many whole days after `trip.dateEnded`, measured against the business date in
  the business timezone. Unset means no record is ever late. The result is stored on the record at first
  submission and is never recomputed.
- The PRD's `createdBy` object is stored as `createdBySnapshot` because the root `createdBy` field is an
  existing owner-id string used by the fisher contract; the submission snapshot artifact also carries it.
- The automatic `COMPLETED` history event is attributed to a `system` actor (assumption to be confirmed).
- `amendmentReason` is relaxed from 1–200 letters/digits/spaces to 1–500 characters without control characters.

## Admin UI Support search and detail (Step 04)

- `/v1/admin/catch-records` and `/v1/admin/catch-records/{reference}` are registered only when
  `ADMIN_ROUTES_ENABLED` is `true` (default `false`) and need a staff token holding `catch-record.admin.read`.
- Free-text terms are matched as a normalised contains (case, accents and punctuation ignored) and need at
  least 3 characters unless another filter is present (`400 SEARCH_TERM_TOO_SHORT`); a term made only of
  punctuation counts as empty. Dates must be real `YYYY-MM-DD` dates (`400 INVALID_DATE`). `pageSize` defaults to
  10 and is capped at 100.
- Display statuses: `received` = first submission not late, `late` = first submission late, `amended` = more than
  one submission. Submission 1 is labelled "Original record" and submission n is "Amendment (n-1)".
- `weightKg` is the sum of the recorded retained, below-minimum and discarded weights; stored weight fields are
  unchanged. `gear.category` is `null` until a category snapshot is stored.
- List rows read the current stored record, so trip and vessel fields can reflect a draft amendment in
  progress; the detail view always reads the immutable submission snapshot.
- Search fields exist only on records committed after this change; the Step 07 back-fill must populate older records.

## Security and privacy

No credential, token, access key, or secret key is introduced by this step (none was added — there is no
new configuration at all). Nothing in this document reproduces a secret value; the local `floci` S3-
emulator credentials referenced above are the well-known public dummy values used by that local tool, not
a real secret, and are not reproduced here regardless.

## Admin UI Support catch entries (Step 06)

- `/v1/admin/catch-entries` needs `catch-record.admin.read-breakdown` and is registered with the other
  `/v1/admin` routes only when `ADMIN_ROUTES_ENABLED` is `true`.
- `catch-entries` is derived data: one document per (gear, catch) of the latest submitted version, written
  right after the submission commits and replaced by an amendment. A failed refresh never fails the
  submission; it is logged with the record id and repaired by the Step 07 rebuild. Records submitted before this
  step have no entries until that rebuild.
- Gears with no recorded catch and species not landed produce no entries. An entry's `weightKg` is the F-3.3
  sum; a species without an FAO code cannot be matched by a species filter (it can be matched by name).
- `species`, `gearType`, `port` and `adminPort` are contains filters resolved in memory against a cached list of
  the distinct values already present in `catch-entries` (`ADMIN_FACET_CACHE_TTL_SECONDS`, default 300), then
  applied as exact `$in` lists. A new value becomes searchable within one TTL. No Reference Data call is made.
- `vessel` and `s` are resolved through the catch-record search fields to at most 5,000 record ids; more, or a
  vocabulary filter matching more than 5,000 values, is `400 FILTER_TOO_BROAD`. A filter that matches nothing
  returns an empty page. A `vessel`/`s` term under 3 characters needs a trip end range.
- Ascending `tripEndDate` sort also flips the tie-break direction so one compound index serves both directions.
