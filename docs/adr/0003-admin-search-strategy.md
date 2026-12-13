# 3. Admin search: indexed structured filters plus trigram contains-matching

Date: 2026-12-13

## Status

Proposed (Accepted only after the PRD §7 benchmark passes)

Conditional: this ADR must not be marked Accepted until the search benchmark at representative volume
(500,000 records and 5,000,000 catch entries, p95 ≤ 500 ms, with trigram index size and write amplification
reported) has passed. Until then the benchmark requirement remains a blocking release gate.

## Context

Staff need case-insensitive "contains" search over trip ID, vessel name, PLN, RSS, creator and status across
about 500,000 records (and about 5,000,000 catch entries) with p95 ≤ 500 ms. A regex scan is too slow;
prefix-only matching is not acceptable.

Alternatives:

- (a) unanchored regex on a normalised field;
- (b) multikey trigram index with confirmation;
- (c) a managed search index (for example Atlas Search), only if the platform supports it.

## Decision

Use (b): indexed structured filters (date range, vessel id, creator id, channel, status predicates) narrow
first; contains terms (≥ 3 characters) use `searchTrigrams: { $all }` then exact confirmation on
`searchText`; shorter terms require another filter.

Catch entries resolve text filters through cached vocabularies built from the entries themselves, and via
record ids from the records search. Admin queries use `secondaryPreferred` where available.

Fall back to (c) if the benchmark fails and the platform confirms support.

## Consequences

### Positive

- Works on any MongoDB; no new infrastructure; admin reads need no other service.

### Negative / Trade-offs

- Extra index size and write cost per submission (reported by the benchmark); mitigated by deriving search
  fields only at submission and by back-fill.
- Minimum term length for unfiltered search.

### Compliance & Governance

- None — fully compliant.
