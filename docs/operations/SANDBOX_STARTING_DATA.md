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

First build the years-of-service file for every player in the start, rostered
and free agents, from the NBA's records (needs stats.nba.com; behind a proxy
set `NODE_USE_ENV_PROXY=1`). Pass the previous file with `--reuse` so only new
players are looked up:

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildNbaYearsOfService.cli.ts \
  [--reuse scripts/architect/data/nba-years-of-service-<previous>.json] \
  <start.json> scripts/architect/data/sandbox-free-agents-2026-11-14.json \
  server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json \
  2025-26 scripts/architect/data/nba-years-of-service-<start-date>.json
```

One rule for every player (`scripts/architect/nbaYearsOfService.ts`). A year
of service is a season on a roster for at least one regular-season day, so the
NBA's games list is a floor (it misses seasons spent injured on a roster) and
the salary site's count is used when it is at or above that floor. The NBA
count repairs a salary-site count below the floor only at 10+ (the June 5
value cut the second digit). A player drafted this season with no NBA seasons
has 0. Everything else is null with the reason in `status`: a count below the
floor under 10, two-way-only careers without a salary-site count (a rules
decision), and unmatched players. Players the NBA lists under another name
belong in `player-scrape/shared/nba_ids_cache.json`. The NBA's `SEASON_EXP`
field is not used; it disagreed with both sources for most players.

Then add the pool to a start built by the step above. Free agents take their
years of service from that file:

```bash
npx tsx scripts/architect/buildSandboxStartWithFreeAgents.cli.ts \
  <start.json> scripts/architect/data/sandbox-free-agents-2026-11-14.json \
  server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json \
  scripts/architect/data/nba-years-of-service-<start-date>.json \
  <new-start-id> public/architect/sandbox-starts/<new-start-id>.json
```

Rostered players' years of service and each team's Mid-Level slot also live
in the private World package, which saved Worlds are built from. Correct the
package first, so a start built from it carries the same values:

```bash
npx tsx scripts/architect/buildCorrectedWorldPackage.cli.ts \
  <financial.json> scripts/architect/data/nba-years-of-service-<start-date>.json \
  <corrected-financial.json>
```

It sets every rostered contract's years of service from the file (a rostered
player missing from it stops the build), moves each Mid-Level to its slot, runs
World creation's package parser and prints the new SHA-256. Then build the
start from the corrected package with the two steps above.

To put a corrected package into use for new saved Worlds (owner OK needed):
store the private archive on Linear BZE-243, pin its SHA-256 and member names
in `ops/scoutzero-google/intake.mjs` and `extract-approved.py`, pin the package
SHA-256s in `scripts/emu/installCurrentWorldPackages.ts`, and point the
`packages` job's installer checkout at that commit. The owner then sets the
`SCOUTZERO_LINEAR_ATTACHMENT_ID` repository variable, comments
`/scoutzero-google packages`, and the Vercel `SCOUTZERO_SIMULATION_*_SHA256`
values are changed in the same release as the new Sandbox pin.

Each team's Mid-Level is placed in `mle`, `taxpayerMle` or `room` by its
amount (`scripts/architect/sandboxMleSlots.ts`, the same rule the team
scraper now applies): the salary site's team page does not name the type, and
each Salary Cap Year has one official amount per type.
