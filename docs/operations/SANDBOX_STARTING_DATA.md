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
of service is a season on an NBA roster (active or inactive list) for at least
one regular-season day; two-way seasons count the same way (owner,
2026-12-05). The NBA's games list is a floor: a season with a game counts, and
a season spent injured on a roster has none. The salary site's count is used
when it is at or above that floor; the NBA count repairs a lower salary-site
count at 10+ (the June 5 value cut the second digit). A player drafted this
season with no NBA seasons has 0. Otherwise, when the player's NBA games cover
every season he could have been on a roster, the NBA count is exact: his
contracts come from the NBA's player-movement feed (a camp deal waived before
a season's first game gives no day of it), and each season's first and last
game day from the NBA's game log. Everything else is null with the reason in
`status`: a season under contract without a game, a count below the floor that
no rule settles, and unmatched players. Pass `--movement <saved-feed.json>` to
reuse a saved copy of the feed (keep it private). Players the NBA lists under another name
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

Rostered players keep the values in the start for now: saved Worlds are built
from a private package with its own copy, and the two must stay the same. The
file already holds rostered players' values for the next build of both.

Each team's Mid-Level is placed in `mle`, `taxpayerMle` or `room` by its
amount (`scripts/architect/sandboxMleSlots.ts`, the same rule the team
scraper now applies): the salary site's team page does not name the type, and
each Salary Cap Year has one official amount per type.

## Contract and extension history

Extensions need each contract's history: trades and renegotiations since it
was signed, seasons with the current team, whether the player stayed with
his drafting team, and MVP, Defensive Player of the Year and All-NBA
selections. Collect them from the NBA's records, next to the years-of-service
step and from the same source:

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildNbaContractHistory.cli.ts \
  <start.json> scripts/architect/data/nba-years-of-service-<start-date>.json \
  <start-date> <last-completed-season> \
  scripts/architect/data/nba-contract-history-<start-date>.json
```

It reads the NBA's player-movement feed (every signing, trade, waiver, claim
and contract conversion since July 1, 2015; signings name the contract kind,
such as Veteran Extension or Two-Way Contract), awards (`playerawards`) and
teams by season (`playercareerstats`). Only structured facts are kept, never
the NBA's text. Later transactions and seasons are left out, so the file
describes the league on the start's date. Each rostered contract is checked:
the salary site's signing date should match an NBA signing within three days,
and an extension should be one the NBA names as an extension. Mismatches are
listed in `contracts[].check` for review.

`--movement <file>` reads a saved copy of the feed instead of downloading it.
Keep that copy private. This file holds the collected facts only; turning them
into each contract's `extensionEvidence` is a separate, later step.
