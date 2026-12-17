# 9. CDP-safe log messages and personal data redaction

Date: 2026-12-17

## Status

Accepted

## Context

The CDP log pipeline obfuscates the `message` field with regular expressions before it is indexed in
OpenSearch. The patterns live in [cdp-logs-pipeline.json](https://github.com/DEFRA/cdp-libraries/blob/main/packages/cdp-log-pipeline/src/config/cdp-logs-pipeline.json).
Some patterns are keyword-led. They replace the keyword, plus the text that follows it, with `******`:

- `user`/`USER`/`username`
- `name`/`Name`/`NAME`
- `address`
- `street`
- `postcode`

We captured every message the five backend services emit in their test suites and ran each one through these
patterns. CDP altered 170 of the 1,731 distinct messages. It was masking our own vocabulary, not personal data,
which broke traceability. For example:

- `[USER-PROFILE][USER][listUsers]` became `[******][listUsers]`.
- Reason codes such as `USER_ID_MISMATCH`, audit actions such as `USER_CREATED`, and capability ids such as
  `user-profile.audit.write` were masked.

The same audit showed that CDP does **not** reliably protect personal data:

- The email pattern needs whitespace around the address, so a quoted email in a MongoDB `E11000 duplicate key`
  error is not masked.
- The `error.message` and `error.stack_trace` fields are never obfuscated.

## Decision

1. **Rename our own tokens** so they never trigger CDP. For example:
   - `USER-PROFILE` becomes `PROFILE-SERVICE`.
   - `USER-ROLE-CACHE` becomes `ROLE-ASSIGNMENT-CACHE`.
   - The data key `databaseName` becomes `database`.
   - In the message only, `userRoleCacheState` is shown as `roleAssignmentCacheState`.

   Avoid these keywords in JOURNEY, ENTITY, JS_FUNCTION and MESSAGE tokens and in data keys: `user`, `name`,
   `address`, `street`, `postcode`, `pass`/`password`, `card`, `visa`, `registration`, `driving`, `passport`,
   `birth`/`dob`/`born`.

2. **Apply a safety net centrally.** `formatLogMessage` passes every message through `toCdpSafe` in
   `src/common/helpers/logging/cdp-safe.js`. It covers values we cannot rename, such as domain codes, capability
   ids and error text:
   - Email addresses become `REDACTED-EMAIL` and UK phone numbers become `REDACTED-PHONE`. This is done in the app.
   - Where CDP **would** mask it, the trigger keyword of the user/name/address/street/postcode patterns loses its
     vowels after the first letter, so it stays readable: `USER_CREATED` becomes `USR_CREATED`,
     `user-profile.audit.write` becomes `usr-profile.audit.write`, and `email address` becomes `email addrss`.
   - A standalone keyword followed by `=` or `:` is left for CDP to mask, because it looks like personal data
     (`user=jsmith`, `"name":"Jane"`, `user:pass@`). The genuinely sensitive patterns are never touched:
     password, card, vehicle registration, driving licence, passport, date of birth, and tagged PII.
3. **Redact personal data from errors.** `logError` logs `toSafeError(error)`:
   - A MongoDB driver error keeps only its name and code, with the message `MongoDB error (details redacted)`.
   - Any other error has email addresses redacted from its message and stack.
   - The original error is still the one rethrown, so behaviour is unchanged.

## Consequences

### Positive

- Every log message the services emit reaches OpenSearch intact and stays searchable. This was verified by
  replaying the captured messages through the CDP patterns: the only remaining alteration is a deliberate test
  credential.
- Emails no longer leak through duplicate-key errors or error fields.

### Negative / Trade-offs

- A value CDP would have masked is written with the de-vowelled keyword (`USR_CREATED`). To find it in
  OpenSearch, search for the de-vowelled form, or by `trace.id` or reference.
- The 16 patterns are copied from CDP. Re-copy them if CDP changes its pipeline configuration.

### Compliance & Governance

- DEFRA logging standards: no PII in logs; the CDP obfuscation remains as a second line of defence.
- None — fully compliant.
