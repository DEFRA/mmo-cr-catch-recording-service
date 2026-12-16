# 6. Take staff roles from the workforce access token

Date: 2026-12-16

## Status

Proposed (set to Accepted when merged)

Partially supersedes ADR 0002 (capabilities for staff came from the User Profile Service role lookup, and
trusting a role claim in the token was rejected).

## Context

ADR 0002 classifies a caller as `staff` from the workforce tenant that validated the token, but still
resolved staff roles through the User Profile Service (as for fishers) using a placeholder vessel part
(`admin--HelplineTeam`). The requirement has changed: the staff access token carries the staff member's roles
and those are to be used; the User Profile Service must not be asked for them.

## Decision

For a `staff` caller only, the roles are read from a configurable claim (`ENTRA_STAFF_ROLES_CLAIM`, default
`roles`) of the **fully validated** token. They are plain role ids (no vessel part), validated with the same
identifier rules as role ids elsewhere, deduplicated and bounded (at most 100). A missing, non-array or
oversized claim yields no roles (the request is authenticated but every admin capability is denied, 403);
invalid entries are dropped, never repaired. The roles are stored on the trusted, frozen authenticated-user
context and consumed by the capability authorizer, which looks them up in the role definitions (still from the
User Profile Service) and applies the unchanged any-role-grants rule.

Customer (`user`) callers are unchanged: roles still come from the User Profile Service and a roles claim in a
customer token is ignored.

Security and observability:

- The caller kind still comes only from the validating tenant, never from a claim.
- Extraction and parsing are logged (`auth.staff-roles`) as a bounded outcome and counts (received, accepted,
  rejected) with a `roleSource` of `access-token`; the authorization decision log also carries `roleSource`.
  Role values, tokens and identifiers are never logged.

## Consequences

### Positive

- No dependency on the User Profile Service for the staff roles lookup; an outage there no longer affects staff.

### Negative / Trade-offs

- Role changes take effect only when the staff token is reissued (token lifetime), with no 5-minute cache.
- Staff decisions carry no User Profile `principal` snapshot (display name / role name), so staff-authored
  audit snapshots have a `null` display name and role name.
- The workforce tenant must be configured to emit the roles claim with role ids that match the role
  definitions.

### Compliance & Governance

- DEFRA Secure by Design: roles are trusted only after full token validation. None — fully compliant.
