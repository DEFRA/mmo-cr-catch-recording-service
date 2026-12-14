import { decodeJwt } from 'jose'

import {
  AccessTokenFailure,
  createAccessTokenValidator,
  FailureSource
} from './access-token-validator.js'
import { extractBearerToken } from './bearer-token.js'

const failure = (reason, source = FailureSource.CREDENTIALS) =>
  Object.freeze({ ok: false, reason, source })

/**
 * Reads the unverified `iss` claim only to choose which trusted tenant must verify the token. Nothing
 * else from the unverified payload is used, and the claim is re-checked by exact match during the full
 * verification against the chosen tenant's keys.
 */
function readIssuer(token) {
  try {
    const { iss } = decodeJwt(token)
    return { issuer: iss }
  } catch {
    return { failureReason: AccessTokenFailure.MALFORMED_TOKEN }
  }
}

/**
 * Validates an access token against the trusted tenants (ADR 0002): the tenant is chosen by an exact match
 * of the token `iss` to a configured issuer before any key is selected, an unknown issuer is rejected,
 * and the token is verified only with the keys, audience and algorithms of that tenant. The caller `kind`
 * on success is the tenant's kind - never a token claim.
 *
 * @param {Object} options
 * @param {ReadonlyArray<{ kind: string, issuer: string, audience: string,
 *   signingKeyProvider: { getSigningKey: Function } | null }>} options.tenants configured tenants only
 * @param {string[]} options.allowedAlgorithms
 * @param {number} [options.clockToleranceSeconds]
 * @param {() => Date} [options.now]
 */
export function createTenantAccessTokenValidator({
  tenants,
  allowedAlgorithms,
  clockToleranceSeconds,
  now
}) {
  const validators = new Map(
    tenants.map(({ kind, issuer, audience, signingKeyProvider }) => [
      issuer,
      {
        kind,
        validator: createAccessTokenValidator({
          signingKeyProvider,
          issuer,
          audience,
          allowedAlgorithms,
          clockToleranceSeconds,
          now
        })
      }
    ])
  )

  /**
   * @param {unknown} authorizationHeader the raw `Authorization` header value
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<Readonly<{ ok: true, kind: string, claims: Readonly<Record<string, unknown>> }
   *   | { ok: false, reason: string, source: string }>>}
   */
  async function validate(authorizationHeader, options) {
    const extracted = extractBearerToken(authorizationHeader)
    if (!extracted.ok) {
      return failure(extracted.reason)
    }

    if (validators.size === 0) {
      return failure(
        AccessTokenFailure.AUTHENTICATION_NOT_CONFIGURED,
        FailureSource.DEPENDENCY
      )
    }

    const { failureReason, issuer } = readIssuer(extracted.token)
    if (failureReason) {
      return failure(failureReason)
    }
    if (typeof issuer !== 'string') {
      return failure(AccessTokenFailure.MISSING_ISSUER)
    }

    const tenant = validators.get(issuer)
    if (!tenant) {
      return failure(AccessTokenFailure.INVALID_ISSUER)
    }

    const result = await tenant.validator.validate(authorizationHeader, options)
    return result.ok
      ? Object.freeze({ ok: true, kind: tenant.kind, claims: result.claims })
      : result
  }

  return { validate }
}
