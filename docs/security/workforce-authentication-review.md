# Workforce-tenant authentication review (PRD Appendix E.1)

Status: **Engineering evidence complete; human sign-off pending.** This review records how the implementation of
PRD F-1 meets each Appendix E.1 criterion. It does not replace the named-role sign-off the PRD requires before F-1
ships to production.

Scope: [ADR 0002](../adr/0002-workforce-tenant-staff-authentication.md), PRD F-1.1 to F-1.3.

## Evidence by criterion

| Check            | Pass criterion                                                                              | Evidence                                                                                                                                                                                                                                                                                                                                                                                  | Result |
| ---------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Issuer selection | Exact `iss` match before key selection; unknown issuer 401; no cross-tenant key use         | `src/authentication/entra/tenant-access-token-validator.js` selects the tenant by exact `Map` lookup of the unverified `iss`, then verifies with that tenant's provider only. `src/plugins/entra-workforce-authentication.test.js`: unknown issuer 401 with zero metadata/JWKS requests; staff-issuer token signed with customer key 401; customer-issuer token signed with staff key 401 | Passed |
| Claims           | Signature, algorithm, issuer, audience, expiry, not-before enforced for every tenant        | Each tenant gets its own `createAccessTokenValidator` (jose `jwtVerify`, algorithm allow-list, exact issuer and audience, required `exp`/`iss`/`aud`, `nbf`). Tests: wrong audience in both directions, expired staff token, malformed token                                                                                                                                              | Passed |
| `kind`           | Derived only from the configured tenant                                                     | `kind` is set from the validating tenant (`createTenantAccessTokenValidator`) and stored in the frozen context. Test: customer tokens carrying `kind`, `roles` or `groups` claims stay `user`                                                                                                                                                                                             | Passed |
| Capabilities     | Staff capabilities only from the User Profile lookup; unknown/absent gives 403              | `src/authorization/staff-capability-authorization.test.js` and `staff-admin-access.integration.test.js`: no roles 403, unrecognised roles denied, capability not in any definition denied, fisher token on admin route 403, staff token on fisher route 403 even when its role lists the fisher capability                                                                                | Passed |
| Configuration    | Incomplete user/staff set or shared issuer fails startup; no wildcard audiences; no secrets | `validate-entra-authorization-config.js` and its tests: partial staff set, incomplete user set, shared issuer, wildcard issuer/audience, non-HTTPS metadata outside local runtime. Messages name settings, never values. No value is committed; `.env.sample` holds placeholders                                                                                                          | Passed |
| Logging          | Tokens never logged; failures log outcome codes only                                        | Unchanged `security-telemetry.js` and scheme reporting: bounded categories, never the token, header, claims or identifiers. The authorisation decision log gained only the non-sensitive `callerKind`                                                                                                                                                                                     | Passed |
| Tests            | Authorisation matrix, cross-tenant replay, expired token, wrong audience                    | Authorisation matrix: `staff-capability-authorization.test.js`. Cross-tenant replay, expired and wrong audience: `entra-workforce-authentication.test.js`. End to end: `staff-admin-access.integration.test.js` (AC-1.1, AC-1.2, AC-1.4)                                                                                                                                                  | Passed |

## Additional controls

- The user-role cache key includes the caller kind, so one subject in both tenants never shares cached roles.
- An admin capability is only allowed for `staff` and a fisher capability only for `user`, decided before any role
  lookup (`CALLER_KIND_NOT_PERMITTED`), so a misconfigured role definition cannot grant fisher access to staff or admin
  access to a fisher.
- `ADMIN_ROUTES_ENABLED` (default `false`) is the roll-back switch; with no `ENTRA_STAFF_*` tenant every admin route
  is `401`.

## Residual risks and follow-ups

- The User Profile Service must publish the six `catch-record.admin.*` capabilities and staff role assignments
  (PRD §9.2). Until then staff receive no capabilities and every admin route is `403` (fail closed). **Blocked on an
  external dependency; not evidenced in this repository.**
- The role id format (`[vessel]--[role]`) forbids spaces in staff role names (for example `Service Manager`); the
  User Profile Service must publish identifier-safe role ids.
- A role lookup for the same subject returns one role set; in practice workforce and customer object ids differ. If
  the same `oid` could exist in both tenants, the User Profile Service must key staff and customer lookups apart.

## Sign-off

| Role              | Name | Date | Decision |
| ----------------- | ---- | ---- | -------- |
| Security reviewer |      |      | Pending  |
| Product owner     |      |      | Pending  |
