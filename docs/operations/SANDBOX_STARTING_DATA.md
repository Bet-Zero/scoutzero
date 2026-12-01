# Sandbox starting data

The no-signup Sandbox starts from the same 2026-27 state as a new current
World: contracts, every team's finances and salary books, and draft picks.
Because a visitor's browser builds it, these inputs are public. Per the
owner's decision (2026-11-29) the public copy carries no source identity: no
provider name, page URLs, scrape times, raw scraped copies, source snapshots
or agent fields. Source names in IDs and notes are neutral.

## Where it lives

- `public/architect/sandbox-starts/<startId>.json`: the public file.
- `src/features/architect/workspace/sandboxStart.ts`: `SANDBOX_START_PIN`,
  the app's pinned start ID, URL and SHA-256. The browser refuses any other
  bytes.

## Making a new version

When new current-World packages are installed (the `financial.json` and
`draft.json` pair the Google operations `packages` job installs):

```bash
npx tsx scripts/architect/buildPublicSandboxStart.cli.ts \
  <financial.json> <draft.json> \
  public/architect/sandbox-starts/<startId>.json
```

The script:

1. Runs World creation's own checks on the private package and the full
   source check: every contract is rebuilt from its retained snapshot.
2. Cleans the data and fails if any source trace remains.
3. Proves parity: a World built from the private inputs and one built from
   the clean inputs hold the same basketball state, with digests and removed
   source fields set aside.
4. Prints the new start ID and SHA-256 for `SANDBOX_START_PIN`.

Commit the new file next to the old one and update the pin. Never edit a
published version in place. Existing Sandboxes keep their own data until the
visitor resets; an untouched Sandbox moves to the new version on its own.
Keep the private inputs out of Git.

## The free-agent pool

A start also carries its free-agent pool: players who were under contract on
June 5, 2026, are on no team's roster in the start, and were confirmed
unsigned. The list (player ID and display name) is committed at
`scripts/architect/data/sandbox-free-agents-2026-11-14.json`. Each free agent's
bio comes from the accepted June 5 release.

Add the pool to a start built by the step above:

```bash
npx tsx scripts/architect/buildSandboxStartWithFreeAgents.cli.ts \
  <start.json> scripts/architect/data/sandbox-free-agents-2026-11-14.json \
  server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json \
  <new-start-id> public/architect/sandbox-starts/<new-start-id>.json
```

Years of service is left empty (`null`) on purpose. The June 5 value cuts off
the second digit for 10+ year players and does not count 2025-26. When the
league's own count (`SEASON_EXP`) is available, add it to the list file, set
it in `sandboxFreeAgents.ts`, and publish a new start version the same way.
