# 7. Structured traceable log message format

Date: 2026-12-16

## Status

Accepted

## Context

Support and operations need to trace one catch record across applications and journeys from logs alone.
Free-form log messages are inconsistent and hard to search.

## Decision

All JS files log through one utility, `src/common/helpers/logging/trace-log.js` (`logInfo`, `logWarn`,
`logDebug`, `logError`), producing bracketed messages:

`[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][extra...]`

For example `[DOCUMENT-SUBMISSION][GBR-2026-SD-BF36AD237][SUBMIT][submitDocument][SUCCESS]`. The `REFERENCE`
token is omitted when no reference is known (e.g. `[JOURNEY][ENTITY][JS_FUNCTION][MESSAGE]`). Brackets and line breaks in values are stripped (prevents log forging); objects
are written as JSON.

**Tokens are free-form literal strings.** `JOURNEY`, `ENTITY` and `MESSAGE` are plain literal strings written
inline in each call and chosen per function (upper-kebab-case recommended, e.g. `ADMIN-NOTES`,
`CATCH-ENTRIES`). There is no constants file or shared token registry.

**When to log:** significant functions log `SUCCESS` at the end of the `try`, and `FAILURE` in the `catch`
(via `logError`, which keeps the stack in the ECS error fields), then rethrow.

**Never log:** tokens, Authorization headers, emails, names, addresses or request bodies.

**Exception:** the Catch Record reference (`GBR-{RSS}-{DDMMYY}-{HHMMSS}`) IS logged as `REFERENCE`, although it
contains a vessel identifier. It is the cross-application business key needed for traceability. See
[ADR 0008](./0008-exception-log-catch-record-reference.md), which is the authority for this exception.

## Consequences

### Positive

- Consistent, searchable, traceable logs from one small utility.

### Negative / Trade-offs

- A vessel identifier appears in logs via the reference; mitigated by making this a single, explicit exception.

### Compliance & Governance

- The Catch Record reference exception to the security instruction is recorded in
  [ADR 0008](./0008-exception-log-catch-record-reference.md). The security instruction file is unchanged.

### Security events

Authentication and authorization events are formatted centrally by `src/authorization/security-telemetry.js`, which builds the
`[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][DATA]` message from allow-listed, already-sanitised fields only; any
caller-supplied free text is ignored. Identifiers are never logged: the only reference permitted is the Catch Record id
(see ADR 0008). Never logged: tokens, `Authorization` headers, cookies, JWT claims (email, name, upn, preferred username),
`oid`/`sub`/user ids, tenant id, role ids, vessel ids, user-profile bodies, `kid`/key material, IP addresses, and raw error
objects or messages.

See [ADR 0009](./0009-cdp-safe-log-messages.md) for how messages are kept safe from CDP log obfuscation and how
personal data is redacted from errors.
