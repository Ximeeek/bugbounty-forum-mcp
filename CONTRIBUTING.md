# Contributing

Use Node.js 22 or newer and install with `npm ci`.

Before proposing a change, run:

```bash
npm run check
npm test
npm run build
```

The normal suite must remain offline. For API integration changes, run `npm run test:live` separately and describe the source behavior observed. Live checks are opt-in because upstream availability is outside this project's control.

## Keep evidence honest

Preserve source URLs, original dates, fetch/cache metadata, tombstones, and explicit coverage. An empty response, a partial thread, and an upstream error must remain distinguishable. Do not infer an exhaustive search from the backend's totals.

Keep all network access in the fixed-origin read transport. New behavior needs a bounded request/output contract and tests for relevant failure cases. Do not add automatic posting, external URL fetching, or snippet execution to read tools.

## Commits and pull requests

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```text
feat(search): preserve comment match provenance
fix(http): honor service retry cooldowns
test(mcp): cover invalid tool arguments
docs: clarify comment search pagination
ci: validate supported Node.js versions
```

Keep each commit focused on one logical change. A pull request should explain the concrete problem, resulting behavior, and validation performed. Mention upstream assumptions and remaining coverage limits when they affect the change.

Never include credentials, cookie exports, personal browser profiles, or local environment/configuration files in a contribution.
