# Changelog

## Unreleased

### Fixed

- Canonicalize upstream UUIDs before duplicate/self-parent checks, parent/context lookups, pagination deduplication and citation normalization (deep audit F05); add eight identity regressions, reaching 102 passing offline tests. See [deep-audit remediation](docs/deep-audit-remediation-2026-12-06.md).
- Preserve Unicode scalar boundaries in per-item/shared text budgets, poll choices, fenced-code text and labels, and query fallbacks (audit F01).
- Expose `commentOffset` and `referenceOffset` for extraction, with an actionable `extraction.next`, window-scoped attribution, snapshot caveats and explicit clipped-body recovery (F05).
- Cap distinct pending reads at 32 with `CLIENT_BUSY`, physical queue removal, total read deadlines and cancellation that preserves other coalesced callers (F06).
- Distinguish exhausted listing pages from empty initial Hot/Rising feeds and avoid recommending New to a New request (F09).
- Expand offline regression coverage from 80 to 94 tests, including actual MCP continuation/cancellation and a 205-comment extraction fixture.

## 0.1.0 — 2026-12-06

### Added

- Twelve read-only MCP tools, a research guide resource, and a topic prompt.
- Live anonymous post/comment search, native feeds, flairs, author profiles, and public activity.
- Nested reply context, deletion markers, explicit coverage, and bounded continuation.
- Poll choices, source links, and inert fenced-code extraction.
- Fixed-origin JSON transport with bounded reads, pacing, retries, cooldowns, and memory-only caching.
- Eighty offline tests and an opt-in real-stdio live acceptance suite.
- English and Polish setup documentation, source research, and dated validation evidence.
- Cross-platform CI and a manually triggered live acceptance workflow.
