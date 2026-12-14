# 2. Accept workforce-tenant tokens and classify callers as user or staff

Date: 2026-12-13

## Status

Proposed (set to Accepted when merged)

Approval gate: acceptance requires human architecture approval, recorded by approval and merge of the pull
request that introduces this ADR. This ADR must be Accepted before the staff-authentication implementation
ships, and the workforce-tenant authentication review (PRD Appendix E.1) must be completed and filed before
that implementation is released.

## Context

The service validates Microsoft Entra External ID access tokens from a single issuer/audience
(`ENTRA_ISSUER`, `ENTRA_AUDIENCE`, `ENTRA_OIDC_METADATA_URL`; renamed `ENTRA_USER_*` by the Admin UI Support
work, with the old names kept as a deprecated fallback for one release). The Web Administration Portal calls
with a staff member's token from the organisation's workforce tenant. Staff and fishers are different
principals with different token tenants and different capabilities.

Alternatives considered:

- (a) a second service deployment for admin;
- (b) trusting a role/group claim in the token;
- (c) a gateway that exchanges tokens.

## Decision

Accept tokens from two trusted tenants, one per kind (user, staff), each configured by flat variables
`ENTRA_<KIND>_ISSUER`, `ENTRA_<KIND>_AUDIENCE`, `ENTRA_<KIND>_OIDC_METADATA_URL`.

The tenant is selected by matching the token `iss` before key selection; an unknown issuer is rejected (401);
keys are only ever taken from the matching tenant. The caller `kind` is the tenant's kind, never a token
claim.

Capabilities come from the User Profile Service role lookup (staff roles use a placeholder vessel part, for
example `admin--Service Manager`); staff are never vessel/owner scoped but may use only the
`catch-record.admin.*` capabilities.

Startup fails if the user set is incomplete, the staff set is partial, or both kinds share an issuer. When no
staff variable is set, staff access is disabled.

## Consequences

### Positive

- One deployment, one authorisation model, default-deny preserved.
- No reliance on token claims for privilege.

### Negative / Trade-offs

- More configuration and a second JWKS/OIDC cache (mitigated by the existing bounded, cached client).
- Staff capability resolution depends on the User Profile Service (fails closed if unavailable).

### Compliance & Governance

- DEFRA security standards; Secure by Design. None — fully compliant. Security review: PRD Appendix E.1.
