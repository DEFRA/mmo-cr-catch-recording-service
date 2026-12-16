# 8. Exception: log the Catch Record reference

Date: 2026-12-16

## Status

Accepted

## Context

`.github/instructions/security.instructions.md` says never to log vessel or licence identifiers. The Catch
Record reference, `GBR-{RSS}-{DDMMYY}-{HHMMSS}`, contains the vessel RSS. Support and operations need this
reference in logs to trace a single catch record across applications (see
[ADR 0007](./0007-structured-traceable-log-message-format.md)).

## Decision

This ADR overrules that instruction as a narrow, explicit exception. Only the Catch Record reference may be
logged, as the `REFERENCE` token, for cross-application traceability.

Other vessel and licence identifiers (`vesselId`, PLN, licence numbers, raw RSS) remain prohibited in logs.

The instruction file is intentionally left unchanged; this ADR is the authority for the exception.

## Rationale

- The reference is the business key shared across applications.
- It already appears on receipts and in CSV exports as the Trip ID.
- The RSS is likely public on the MMO vessel register.
- Approved by the product owner.

## Consequences

### Positive

- Logs can be traced end-to-end across applications by one key.

### Negative / Trade-offs

- A vessel-derived value appears in logs. It is limited to the reference only and no other identifier is
  permitted.

### Compliance & Governance

- Reviewers must treat the Catch Record reference in logs as allowed.
- Log retention and access are governed by CDP.
- Record security/DPO sign-off here when obtained.
- Deviation from the security instruction: recommend logging it with DEFRA Delivery Architecture
  (delivery.architecture@defra.gov.uk).
