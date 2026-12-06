# Deep-audit remediation — 6 December 2026

The fresh three-server audit identified **F05: case-equivalent UUIDs were treated as different comment identities**. The fix is committed locally as `58cef885b79fc59d7d38d287030c57efc4795fed`.

## Trigger and resulting behavior

An upstream response could contain lowercase and uppercase spellings of one UUID, or reference a parent using a different spelling. Before the fix, duplicate nodes could inflate visible counts and yield a false complete-thread assertion. Mixed-case parent references could lose ancestor context, appear missing, fail nested-parent validation, or bypass the direct self-parent check. This condition was reproduced with synthetic valid responses; it was not observed in the live forum sample.

The shared UUID response schema now validates and canonicalizes IDs to lowercase before graph construction, pagination deduplication, normalization, or citation URL creation. This covers post/comment IDs, parent references, flair IDs, and poll-choice IDs. Canonical duplicates and self-parenting produce `SCHEMA_CHANGED`. Comment selection, ancestors, direct replies, missing-parent IDs, and returned-post validation use the same identity. Existing uppercase request forms remain accepted. Text, authorship, timestamps, tombstones, and source fetch metadata retain their existing meaning.

Flat responses with parent-bearing nodes incorrectly placed at the root remain conservatively incomplete: canonicalization resolves the known parent and context, but does not invent nesting. Such a response can have `missingParentIds:[]` while `graphComplete:false` and `completeAgainstReportedCount:false`. Properly nested mixed-case responses retain complete graph coverage when their visible count matches the separately fetched post counter.

## Acceptance and verification

- `npm run check`, `npm test`, and `npm run build` passed. The full offline suite contains **102 passing tests**.
- Eight new tests in `tests/uuid-identity.test.ts` cover canonical fields and citations, case-variant duplicate/self-parent rejection, flat and nested relationships, tombstone ancestors, direct replies, missing-parent deduplication, false-completeness prevention, uppercase input controls, and listing/search deduplication.
- Independent probes against the compiled distribution reproduced duplicate/self-parent rejection and correct parent equivalence, ancestors, direct replies, and completeness. The coordinating audit reran the case-identity probes and the fault-content harness; the latter passed **26/26 checks**.
- `node --import tsx scripts/live-smoke.ts` passed **16 real-stdio live acceptance checks** on 6 December 2026, spanning all 12 advertised tools, the guide resource, and the research prompt. It ran without `--record`, preserving the earlier recorded live-validation file. Combined stdout/stderr is retained in the external remediation evidence directory as `bugbounty-live.log`.

Live success is a dated observation of public upstream availability. The offline identity controls establish the mixed-case behavior independently of whether the current upstream happens to emit mixed-case UUIDs.
