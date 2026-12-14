# Catch Recording resource authorisation

> Produced by Phase 4, Step 14
> (`design/github-prompts/step-14-implement-resource-authorisation-policies.md`). Owned by
> `src/catch-recording/security/`. The underlying decisions are recorded in
> [`docs/configuration-decisions.md`](./configuration-decisions.md) → "Phase 4 decisions (Steps 13-16)".

## Purpose

Resource authorisation answers one question only: **may this already-authenticated caller perform this
operation on this resource?** It is explicit and default-deny, and it is deliberately separate from:

- **Authentication** ("who is the caller?") — produced by Entra bearer-token validation ([`entra-authentication.md`](./entra-authentication.md)).
- **Lifecycle policy** ("is this operation valid for the resource's current state?") — Step 08.
- **Validation** ("is the supplied data valid?") — Step 07.
- **Persistence** ("how is the resource stored and retrieved?") — Step 09.

Knowing a Catch Record ID or a vessel ID is never, by itself, proof of access.

## Trusted inputs only

Every policy in this module consumes only:

- The trusted `{ userId, kind }` authentication context (see [`entra-authentication.md`](./entra-authentication.md)).
- Explicitly-supplied trusted resource attributes (e.g. a Catch Record's `ownerUserId`, which is always
  server-owned) or a trusted, already-resolved fact (e.g. `accessibleVesselIds`, resolved by a later
  step's Reference Data Service composition — never fetched by this module itself).

No policy here calls MongoDB, the Reference Data Service, Hapi, Boom, or Joi directly
(`architecture-boundary.test.js` enforces this).

## The policy-outcome contract

`policy-outcome.js` defines one small, deterministic outcome: `{ decision }`, where `decision` is one of
`ALLOWED`, `AUTHENTICATION_REQUIRED`, `ACCESS_DENIED`, or `NOT_FOUND`. `policy-errors.js`'s
`enforcePolicyOutcome` converts a non-`ALLOWED` outcome into the existing Step 03 `ApplicationError` — no
new error category or per-operation error code is introduced:

| Decision                  | Category                 | HTTP |
| ------------------------- | ------------------------ | ---- |
| `AUTHENTICATION_REQUIRED` | `AUTHENTICATION_FAILURE` | 401  |
| `ACCESS_DENIED`           | `AUTHORISATION_FAILURE`  | 403  |
| `NOT_FOUND`               | `RESOURCE_NOT_FOUND`     | 404  |

## Not-found versus access-denied

- **Ownership-scoped policies** (read, draft-update, draft-abandonment, submission, amendment,
  artifact-access) deny a missing/mismatched owner with safe `NOT_FOUND` — consistent with Step 09's
  owner-scoped persistence, which already returns no accessible resource rather than confirming another
  owner's record exists. This prevents horizontal resource enumeration.
- **Vessel-access and vessel-profile policies** deny with `ACCESS_DENIED` — a vessel
  identifier or a missing administrative permission is not owner-secret information.

## The ten policies

| Policy                                                                      | File                        | Gate                                                                   |
| --------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------- |
| Vessel access                                                               | `vessel-access-policy.js`   | Authenticated + vessel ID present in the trusted `accessibleVesselIds` |
| Catch Record ownership                                                      | `ownership-policy.js`       | Authenticated + exact `userId === ownerUserId` match                   |
| Read / draft-update / draft-abandonment / submission / amendment / artifact | `resource-access-policy.js` | The ownership check above, one distinctly-named function per operation |
| Vessel-profile access                                                       | `vessel-profile-policy.js`  | Same gate as vessel access                                             |

Six operations (read, draft-update, draft-abandonment, submission, amendment, artifact-access) share
identical authorisation gating today — one internal implementation, six distinctly-named, individually
tested entry points, so each can diverge independently later without affecting the others.

## Staff callers and admin capabilities

The capability catalogue (`src/authorization/capabilities.js`) is closed and now holds eleven capabilities: the
five fisher capabilities and the six staff capabilities `catch-record.admin.read`, `.read-history`,
`.read-breakdown`, `.note`, `.amend` and `.export` (PRD F-1.2). The capability authorizer enforces the caller kind
before any role lookup:

- an admin capability is only ever allowed for a `staff` caller, and a fisher capability only for a `user` caller;
  any other combination is denied (`CALLER_KIND_NOT_PERMITTED`, `403`) even if a role definition lists it, so a staff
  identity can never obtain fisher access (or the reverse) through the admin path;
- staff roles use a placeholder vessel part (for example `admin--HelplineTeam`); the vessel part is ignored. A
  staff decision is not vessel scoped and carries an empty `grantedVesselIds`;
- fisher vessel and ownership scoping is unchanged;
- the user-role cache is keyed by caller kind and subject, so the same subject in both tenants never shares
  cached roles;
- the role lookup accepts `schemaVersion` `1.0` and `1.1`; `1.1` may carry `principal { kind, displayName, roleName? }`,
  retained as a display snapshot only and never used for authority.

The resource-ownership policies below remain the fisher-side rules; admin routes (added in later steps) do not
call them because staff are not owner scoped.

## Security and privacy

- Only own-enumerable allow-listed properties are read; an inherited/prototype-chain property is never
  trusted.
- No outcome ever contains a resource, an owner ID, a vessel permission, a scope, or a token.
- No policy input is mutated; no policy output shares a mutable reference with its input.
- No unknown role, scope, or operation ever receives a default allow.

## Explicit exclusions

- No Reference Data Service call, MongoDB query, or persistence mutation.
- No business operation (draft creation, submission, completion, amendment orchestration).
- No generic policy engine, wildcard permission, or environment-based bypass; administrator access exists only as the six catalogued staff capabilities above.
- No Redis or application-cache technology.
- Step 15's Reference Data Service client, Step 16's vessel-access composition with real Reference Data
  Service resolution, and later route-specific policy composition are explicitly deferred.

## Staff amendments (PRD F-5)

`PUT`, `PATCH`, `POST .../submission` and `POST .../edit-start` on `/v1/catch-records/{catchRecordId}` declare a
`staffCapability` (`catch-record.admin.amend`) alongside their fisher capability (`protectedRoute`). The capability
enforcement plugin evaluates the staff capability for a staff caller and the fisher capability for a user caller;
a startup check rejects an uncatalogued `staffCapability`. `POST` create, `DELETE` abandon and all fisher `GET`
routes have no staff capability, so staff are refused (`CALLER_KIND_NOT_PERMITTED`, `403`).

`resolveRecordAccess` (`src/catch-recording/controller/record-access.js`) then resolves the record owner: a fisher is
the owner; for staff the record is loaded by id (`404 CATCH_RECORD_NOT_FOUND` when absent) and must have been
submitted at least once (`403 ADMIN_ACTION_NOT_PERMITTED` for a never-submitted draft). Persistence keeps using the
record owner; idempotency claims are scoped to the caller. Staff attribution lives in `amendment.amendedBy`,
`submissions[].actor` and the history `actor` / `actorUserId`; the root and snapshot `submittedBy` / `updatedBy` stay
the owner so fisher reads never reveal a staff id. Fisher history and the PDF show `MMO staff`, and the owner JSON
download redacts the staff identity (see `docs/catch-recording-artifacts.md`). A staff resubmission is recorded on
the `helpline` channel. Staff-token access to the Reference Data Service for resubmission revalidation, and the
business approval of staff attribution (PRD §11), are open.
