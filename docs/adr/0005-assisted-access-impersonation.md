# 5. Assisted access: staff acting as a fisher (deferred)

Date: 2026-12-13

## Status

Proposed — NOT approved for implementation. Requires the security review in PRD Appendix E.2 and product-owner
re-approval.

## Context

Helpline staff may need to operate the Catch Recording client as the fisher. This is an impersonation surface.

## Decision (proposed, for review)

A short-lived grant issued by the User Profile Service is presented in `X-Assisted-Access-Grant`; this service
validates it with the User Profile Service (cached until `expiresAt` or 60 s), authorises the request as the
grant's user (never with staff capabilities), and records `actor.kind = staff` and `channel = helpline` on
everything changed.

Nothing in this ADR is implemented. Until it is Accepted, the header is not supported and must be rejected
(400) if received.

## Consequences

To be completed by the security review. Open risks are listed in PRD Appendix E.2.

### Compliance & Governance

- Security review and DEFRA architectural governance sign-off required.
