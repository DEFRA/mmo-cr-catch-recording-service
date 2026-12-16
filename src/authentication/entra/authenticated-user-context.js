import { ENTRA_AUTH_STRATEGY } from './entra-auth-strategy.js'
import { CallerKind } from './entra-tenants.js'

// The identifier is treated as an opaque value (`oid` is a GUID, `sub` is an opaque base64url string, and
// the claim is configurable), so only a bounded, URL-path-safe character set is enforced; no case folding.
const MAXIMUM_USER_ID_LENGTH = 128
const USER_ID_FORMAT = /^[A-Za-z0-9._~-]+$/
const MAXIMUM_CLIENT_ID_LENGTH = 128
const CLIENT_ID_FORMAT = /^[A-Za-z0-9._~-]+$/
// v2 tokens carry the client registration in `azp`, v1 tokens in `appid`
const CLIENT_ID_CLAIMS = Object.freeze(['azp', 'appid'])

export const UserContextFailure = Object.freeze({
  USER_ID_CLAIM_NOT_CONFIGURED: 'USER_ID_CLAIM_NOT_CONFIGURED',
  INVALID_CALLER_KIND: 'INVALID_CALLER_KIND',
  MISSING_USER_ID_CLAIM: 'MISSING_USER_ID_CLAIM',
  INVALID_USER_ID_CLAIM_TYPE: 'INVALID_USER_ID_CLAIM_TYPE',
  INVALID_USER_ID_FORMAT: 'INVALID_USER_ID_FORMAT'
})

// Only contexts built by this module count as an authenticated user, so no other principal (for
// example a legacy mock principal) can satisfy the contract by shape alone.
const trustedContexts = new WeakSet()

const failure = (reason) => ({ ok: false, reason })

/** Own, non-null claim value, or `undefined` when the claim is absent. */
function readOwnClaim(claims, name) {
  if (claims === null || typeof claims !== 'object') {
    return undefined
  }

  return Object.hasOwn(claims, name) ? (claims[name] ?? undefined) : undefined
}

/**
 * The calling client registration id from the validated claims (`azp`, else `appid`): a bounded,
 * URL-path-safe string, or `null` when absent or malformed. It is advisory metadata (used to validate the
 * record channel) and never causes authentication to fail.
 */
function readClientId(claims) {
  for (const name of CLIENT_ID_CLAIMS) {
    const value = readOwnClaim(claims, name)
    if (
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= MAXIMUM_CLIENT_ID_LENGTH &&
      CLIENT_ID_FORMAT.test(value)
    ) {
      return value
    }
  }

  return null
}

/**
 * Builds the minimal immutable authenticated-user context from the claims of a fully validated token.
 * Uses exactly the configured identity claim - there is no fallback claim - and fails for a missing,
 * null, non-string, multi-valued, empty, whitespace, over-long or malformed value. Apart from the bounded
 * client registration id (`clientId`) and, for staff only, the separately validated role ids, nothing else
 * from the token (claims, scopes, token) is copied.
 *
 * `kind` is the kind of the trusted tenant that validated the token (`user` by default); it is never read
 * from the claims.
 *
 * A `staff` context additionally carries `roles`: the already-validated plain role ids extracted from the
 * token by the caller (see `extractStaffRoles`). A `user` context never carries roles.
 *
 * @param {Readonly<Record<string, unknown>>} validatedClaims claims returned by a successful validation
 * @param {string | null} userIdClaim the configured `entra.userIdClaim`
 * @param {'user' | 'staff'} [kind] the validating tenant's kind
 * @param {ReadonlyArray<string>} [staffRoles] validated role ids; used only for a `staff` caller
 * @returns {{ ok: true, user: Readonly<{ userId: string, kind: 'user' | 'staff', clientId: string | null, roles?: ReadonlyArray<string> }> } | { ok: false, reason: string }}
 */
export function createAuthenticatedUserContext(
  validatedClaims,
  userIdClaim,
  kind = CallerKind.USER,
  staffRoles = []
) {
  if (!Object.values(CallerKind).includes(kind)) {
    return failure(UserContextFailure.INVALID_CALLER_KIND)
  }
  if (typeof userIdClaim !== 'string' || userIdClaim.length === 0) {
    return failure(UserContextFailure.USER_ID_CLAIM_NOT_CONFIGURED)
  }

  const value = readOwnClaim(validatedClaims, userIdClaim)
  if (value === undefined) {
    return failure(UserContextFailure.MISSING_USER_ID_CLAIM)
  }

  if (typeof value !== 'string') {
    return failure(UserContextFailure.INVALID_USER_ID_CLAIM_TYPE)
  }

  if (value.length > MAXIMUM_USER_ID_LENGTH || !USER_ID_FORMAT.test(value)) {
    return failure(UserContextFailure.INVALID_USER_ID_FORMAT)
  }

  const user = Object.freeze({
    userId: value,
    kind,
    clientId: readClientId(validatedClaims),
    ...(kind === CallerKind.STAFF && {
      roles: Object.freeze([...staffRoles])
    })
  })
  trustedContexts.add(user)

  return { ok: true, user }
}

/**
 * True only for a context created by {@link createAuthenticatedUserContext}.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAuthenticatedUserContext(value) {
  return trustedContexts.has(value)
}

/**
 * The single narrow accessor for the trusted caller of a request. Returns the context only when the
 * request was authenticated by the Entra strategy with a context built by this module, otherwise `null`.
 * Never reads a body, query, route parameter, header or cookie.
 *
 * @param {import('@hapi/hapi').Request} request
 * @returns {Readonly<{ userId: string, kind: 'user' | 'staff', clientId: string | null, roles?: ReadonlyArray<string> }> | null}
 */
export function getAuthenticatedUser(request) {
  const { auth } = request

  return auth?.isAuthenticated &&
    auth.strategy === ENTRA_AUTH_STRATEGY &&
    isAuthenticatedUserContext(auth.credentials)
    ? auth.credentials
    : null
}
