# Sandbox starting data

The no-signup Sandbox starts from the same 2026-27 state as a new current
World: contracts, every team's finances and salary books, and draft picks.
Because a visitor's browser builds it, these inputs are public. Per the
owner's decision (2026-11-29) the public copy carries no source identity: no
provider name, page URLs, scrape times, raw scraped copies, source snapshots
or agent fields. Source names in IDs and notes are neutral.

## Where it lives: starting snapshots

New Worlds and fresh Sandboxes start from the **current starting snapshot** in
Firestore (`functions/src/architect/startingSnapshots.ts`):

- `architect_privateSimulationPackages/{financial|draft}-<sha256>`: the
  private World packages, named by their content. Never public.
- `architect_startingSnapshots/<date>-<key>`: one record per snapshot (its two
  package pins, its public Sandbox start in `publicStartParts`, the checks it
  passed, who published it and when, and the snapshot before it).
- `architect_startingSnapshots/current`: which snapshot is current.

Snapshots are never changed or deleted, so every earlier one stays available.
A saved World copies its starting state when created, so a new snapshot never
changes an existing World. World creation (`server/architectWorld.ts`) reads
`current` for each new World. The Sandbox asks the site's server
(`/api/architect/sandbox-start`, `server/sandboxStart.ts`), which reads it
with the World server's identity; visitors never read Firestore.

Before the first snapshot exists, World creation uses the Vercel
`SCOUTZERO_SIMULATION_*_SHA256` pins and the Sandbox uses the start bundled
with the app (`public/architect/sandbox-starts/`, pinned by
`SANDBOX_START_PIN`). The Sandbox also uses the bundled start when the server
cannot be reached, and then never replaces a Sandbox on another start.

## Publishing a snapshot

The `starting-snapshots` GitHub job (`.github/workflows/starting-snapshots.yml`)
runs `scripts/architect/publishStartingSnapshot.cli.ts`. It runs when changes
to the collected starting data reach `main`, daily, or by hand. It:

1. Reads the current snapshot's packages from Firestore.
2. Applies the repository's collected data: every team's Mid-Level in the slot
   its amount names, and every rostered player's years of service
   (`worldPackageCorrections.ts`); the owner's contract corrections (below);
   extension evidence on every rostered contract
   (`contractExtensionEvidence.ts`, below); then the free-agent pool.
3. Runs every check: World creation's package parsers and coverage, the full
   contract source check (every contract rebuilt from its retained snapshot),
   the source-trace scrub, private/public World parity, and the free-agent
   pool's checks.
4. If the result is the current snapshot, writes nothing. Otherwise writes
   the new snapshot and then moves `current` to it.

Merging a change to the collected data is the approval (owner decision,
2026-12-06). To check without writing, run the job with `dry-run`. To roll
back, run it with `move-to` set to an earlier snapshot ID: that only moves
`current`.

Locally, against the demo emulator (`FIRESTORE_EMULATOR_HOST=127.0.0.1:8082`):

```bash
npx tsx scripts/architect/publishStartingSnapshot.cli.ts --target=emulator \
  [--dry-run] [--bootstrap-financial=<sha256> --bootstrap-draft=<sha256>]
npx tsx scripts/architect/proveStartingSnapshotRotation.ts
npx tsx scripts/architect/proveExtensionEvidence.ts
```

The second command proves that a second snapshot changes what new Worlds and
fresh Sandboxes start from and leaves a World from the first unchanged. The
third proves a new World's contracts carry extension evidence and that the
extension rules allow and refuse on it. The
emulator must be the pinned version (`npm run cloud:setup`), which accepts a
World's 8 MB first write.

`scripts/architect/buildPublicSandboxStart.cli.ts` still builds a public start
file from a pair of package files, with the same checks, for inspection.

## Contract corrections

`scripts/architect/data/contract-corrections-<date>.json` holds contract
figures the collected pages got wrong, as the owner recorded them
(`src/features/architect/utils/contractSource/contractCorrections.ts`). Each
correction names one player's contract and lists every figure it changes,
with the page's value (`from`) and the right one (`to`). The publisher applies
it to the contract records (the release's pages, retained beside them as an
owner supplement) and to the team books (every roster copy, with the team's
totals moved by the change in the current Season's cap hit). The two were
collected separately and can hold different figures, so a correction may name
one of them (`appliesTo`).

A correction can also record a Season's Salary-Cap percentage
(`capPercent`, e.g. 25 for a maximum extension), which the pages never show:
its `from` is `null`, it fixes the contract pages only
(`appliesTo: "contract-pages"`), and it sets that Season's Salary as that
percentage of the Contract's first-Season Salary Cap. The poison pill and the
trade-bonus maximum use it.

A correction applies only while the page still shows every `from` value. Once
the page shows every `to` value it drops out. Any other mix, a correction
that names no rostered contract, or one that moves a team across the tax line
or an apron stops the run, and nothing is published.

A new correction reaches new Worlds and fresh Sandboxes when it is merged:
the job's run for that push rebuilds even with no new NBA moves (below).

## New NBA moves (nightly check)

The data refresh (owner, December 8) checks nightly and refreshes only when the
NBA made a move. Step 1 is the check: the `nba-moves-check` GitHub job
(`.github/workflows/nba-moves-check.yml`) runs every night at 10:41 UTC. It
reads the current starting snapshot's date from the site's public Sandbox endpoint (no credentials), lists the NBA's moves
dated after it from the player-movement feed (`scripts/architect/nbaNewMoves.ts`),
and comments the new ones on the open issue "Data refresh: new NBA moves". Each
move is listed once; a move that includes draft picks is flagged, because the
feed does not say which picks. It changes no data. Run it by hand from the
Actions tab, or locally:

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/checkNewNbaMoves.cli.ts --since=2026-11-14
```

## Refreshing the data from new moves

Step 2 runs inside the daily `starting-snapshots` job (`--refresh`, on by
default; a manual run can turn it off). Before the checks it:

1. Reads the NBA's moves from a week before the current data's date (so a
   move the NBA posts late is still seen) and keeps the ones the current
   rosters do not show yet. It also checks for pending pick changes and new facts.
2. Rechecks team pages for clubs with roster moves this regular season.
   This catches later contract corrections and charges for expired deals even
   when the roster already matches. A missing move (both sides of a trade)
   or changed payroll triggers collection of the team's player pages. The
   collector waits three seconds between pages. A refused or failed page
   stops publication. A paid Ten-Day charge needs a matching NBA signing,
   contract section, expiry date and cap hit. The refresh log labels the
   source salary before the subsequent reviewed corrections.
3. Rebuilds each touched team with the same builder as the November 14 package
   (`buildSimulationTeam`), matching players by their salary-site page address.
   Hand-reconciled facts carry forward: unsigned first-round picks, RFA
   tenders and a corrected hard cap. Signing exceptions stay with the signing
   team. A team's hard cap cannot relax within the season. Roster charges
   must reconcile with the page before corrections and with rebuilt Team Salary
   afterwards. Two-Way pay is excluded under CBA2-C20.3. A conflicting club
   on a rest-of-season minimum requires a reviewed NBA roster check in
   `nba-new-player-facts.json`, a matching NBA signing, both team pages
   and matching prorated contract amounts. Prior dead money stays in place. The page can still list
   a current-Season cap hold for a player the project has no record of (no
   contract last Season). It gets a placeholder ID, and the publisher's
   existing stale-hold rule removes it and lowers Team Salary, as it did for
   the November 14 package. If a placeholder is left after that, the run stops.
4. Adds the rebuilt rosters' player pages to the next version of the contract
   release (the newest page for a player wins) and moves the packages to the
   refresh time. The release holds contracts for rostered players only, as
   the November 14 release did: a player now on no roster (waived, released)
   drops out, and his dead money stays on the team's page. His current page is
   not read as a contract: a free agent's page shows none, and read as one it
   gives his oldest deal. The run stops unless every rostered player has a
   record, no one else does, and only players on a rebuilt roster changed. Every
   untouched team's dated SIMULATION assumption moves forward too, citing the
   move feed (by SHA-256) as the check that it had no moves.

Then every move in that window must show on the rebuilt rosters: signed,
claimed or traded players on their new team, waived players off theirs (a
10-day deal only during its ten days; a player whose last move is an ended
10-day deal needs nothing). The feed dates moves by day with no time, so when a
player's last day holds several moves (signed and waived the same day), a
roster matching any of them passes; for the free-agent pool such a day is not a
clear waiver, and he is listed, not added. If the salary site has not caught up,
the run stops and nothing is published; the next run tries again. A move whose
player cannot be identified also stops it: add his NBA ID to
`player-scrape/shared/nba_ids_cache.json`. Then every existing check runs and
the snapshot publishes.

NBA facts for players new to the data (NBA ID, regular seasons played, awards,
teams by season) come first from the committed
`scripts/architect/data/nba-new-player-facts.json`, then from stats.nba.com.
Its stats API does not answer GitHub's servers (the move feed, a static file,
does). After its first failure in a run it is not called again, and a player
with no committed facts gets null years of service and no extension evidence
(needs input). The run summary says so (`nbaStatsUnreachable`). To fill them,
run the refresh from a machine stats.nba.com answers and commit the facts it
collected (`nbaFacts` in the summary). The next run applies them even with no
new moves (`factsApplied` in the summary). Facts the history builder would not
use (a player already in the committed history file, or facts for another NBA
ID than the one on record) never count, so a run cannot republish every night. The facts file's `throughSeason`
must equal the data's, or the run stops.

Once a refresh has published, the current snapshot is newer than the committed
data files (years of service, contract history, free-agent pool). A later run
with no changed inputs keeps that snapshot. Pushes to main that trigger
`--rebuild` also reapply the merged corrections, league facts and contract
history to the current snapshot, so a fix can reach the site even between
NBA transactions.

The NBA feed names the clubs moving draft consideration. The publisher
matches reviewed transactions in `startingDraftRights.ts` to their detailed
trade rows before changing the initial holders. It retains all prior connected
rights and appends only disjoint programs. Each new snapshot dates every
team's seven-draft window within its existing boundaries. Unconfirmed swap
terms stay unavailable. New pick-only moves without reviewed details get
visible pending notes, even when rosters do not change. To add reviewed terms,
update the source checks and mapping together and include the integration
change in `startingDataRefresh.ts` or run the normal refresh job.

Waived players join the Sandbox's free-agent pool (see below).

## The free-agent pool

A start also carries its free-agent pool: players who were under contract on
June 5, 2026, are on no team's roster in the start, and were confirmed
unsigned. The list (player ID and display name) is committed at
`scripts/architect/data/sandbox-free-agents-2026-11-14.json`. Each free agent's
bio comes from the accepted June 5 release.

After a data refresh the pool carries forward. It holds the committed list,
plus the current snapshot's pool, plus every player who is on no roster and
whose latest NBA move is a waiver: one who left a rebuilt team now, or one
waived in the refresh window (a waiver the NBA posted after the refresh that
dropped him). Anyone now on a roster is removed. A later entry updates a
player's last team, bio and years of service; years of service travel with
him when the years-of-service file lacks him. A player who left with any other last move (retired, overseas,
unknown) is listed in the run summary (`leftButNotAdded`) and not added. A
waived player's last team is the team that waived him. His bio comes from the
June 5 release, or else from his last salary-site page or published pool entry;
a player with neither is listed in the summary and not added.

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

Rostered players' years of service come from the same file: the publisher
sets them in the World package, so new Worlds and the Sandbox always agree.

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
Keep that copy private.

### League season figures

Extension limits also need the league's figures for the season: the Salary
Cap, when the moratorium ends, and each season's first game day (Rookie
Scale deadlines). Collect them next to the history file:

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildLeagueSeasonFacts.cli.ts \
  <downloaded-copy-of-the-release>.html \
  https://pr.nba.com/<season>-salary-cap/ <published-date> <season> \
  scripts/architect/data/league-season-<season>.json
```

The Salary Cap and moratorium end are read from a downloaded copy of the
league's official release; the build stops if the release does not state
them. The copy is an NBA source copy, so it stays out of this public
repository; the file records the release's address and SHA-256, so anyone
can download it again and check it. First game days come from the
NBA's game log. The release does not state the Estimated Average Player
Salary. The league sends it to teams, and the yearly "salary cap set" reports
repeat it (for example Hoops Rumors' "Salary Cap, Tax Line Set For <season>
NBA Season"). Record it by hand: `estimatedAveragePlayerSalary` for the
season, and `estimatedAveragePlayerSalaries` by Salary Cap Year ("2027" for
2026-27), keeping earlier years so extensions signed last season are checked
against their own season's figure. Recorded so far: 2025-26 $13,870,000 and
2026-27 $15,163,000 (retrieved 2026-12-12). Without it the rules allow a
first extended salary up to 140% of the player's own final salary only, and
a recent extension's trade timing needs input. A later season's Salary Cap is not set until that
season, so the current one stands in for it, marked as unpublished. It is
used only as a ceiling (maximum salaries come out a little low, never high).
A Designated Veteran salary must be an exact share of that season's cap, so
those extensions are refused until the cap is published, with that reason.

### From facts to extension evidence

The publisher rebuilds the World package's contract release with each
rostered player's NBA history (with years of service) and the league figures
retained beside the contract pages. The same code that builds every contract
record then adds its `extensionEvidence` and `extensionLeagueEvidence`, and
the full source check rebuilds them, so the evidence is covered by the same
check as the contract. The rebuilt release keeps its ID and gets the next
version, naming the one it replaces; the same data again gives the same
release.

Signing times are not published: every signing date is taken at noon
Eastern (owner decision, 2026-12-06). The extension rules compare the date
the facts run through, not the date they were collected, with the World's
date (owner decision, 2026-12-06). Contracts signed before July 1, 2015 have
no complete transaction history in the feed, and the rules say so.

The rules follow the 2023 CBA text. The owner supplied the copy and
accepted it as the rule source for these details, which the pinned rulebook
names without spelling out (owner decision, 2026-12-06; SHA-256
bf178ca0…7ab32):

- Qualifying Veteran (I §1(yy)): some or all of each of the three preceding
  Seasons with the team; trades keep the clock, a waiver claim or a signing
  with a new team starts it in that Season.
- Designated service route (II §7(a)(ii), §7(c)(ii)): the team he first
  signed a contract with, or changed teams only by trade within his first
  four Salary Cap Years under contract.
- Higher Max Criteria (II §7(a)(i)): All-NBA or Defensive Player of the Year
  in the last Season or two of the last three, or MVP in one of the last
  three. A winner met the games requirement (XXIX §6(a)).
- A rookie-scale extension is extended later under the Veteran rules, with
  its own length and signing date (VII §7(a)(1)(B), §7(b)).
- A Designated Veteran Extension is offseason-only, no sooner than the third
  anniversary, with one or two Seasons left and seven or eight Years of
  Service when signed (VII §7(a)(1), II §7(c)(ii)). The retained facts cover
  extensions signed in the release's Salary Cap Year.

## Options (placeholder terms; replace later)

The contract pages record an option's date only once it is decided, so the
245 undecided options in the November 14 start had no deadline or option
terms. Until each contract's own terms are collected, the publisher fills them
from the CBA (owner decision, 2026-12-07: "Option 1 for now with a note that
we need to update it to the actual information in the future at some
point"). **To do: replace these with each contract's actual option terms
when they are collected.**

- Deadlines: Rookie Scale Team Options October 31 two Salary Cap Years before
  the option Season, the next business day on a weekend (CBA VIII §1(a));
  other options 5:00 p.m. Eastern on June 29 before the option Season (XII
  §4), the latest a contract may set.
- Terms: no conditions (XII §3); the option Season keeps the prior Season's
  terms and protection (XII §1(v), §2(a)(v)); notice by personal delivery,
  email, or certified or registered mail (VIII §1(a)), copied to the Players
  Association (XII §5); a Player Option protects salary before it is
  exercised (alternative A, XII §2(a)), which never understates what a team
  owes.
- Restricted free agency on declining: three or fewer Years of Service at the
  June 30 after the contract's last Season (XI §4(b)), from the collected
  Years of Service.
- A second-round pick's contract is not a Rookie Scale Contract (I §1(jjj)).
- Decisions the pages missed, already past their deadline, are recorded from
  the owner in `scripts/architect/data/option-decisions-<date>.json` (each
  entry names its source). Every recorded decision must match an option the
  pages leave open, or the publisher stops.

Options whose option-year bonuses are lower than the prior Season's stay
"needs input": the CBA forbids that (XII §1(iv), §2(a)(iv)), so the source
row is contradictory and needs checking.

## Cap holds for players with no contract last season

The salary source lists current-season cap holds for some players with no
contract last season, many long retired (for example Rajon Rondo, Andre
Iguodala, Andrew Bogut). A cap hold's amount comes from the player's last
contract, so these cannot be sized by the rules.

Owner decision (2026-12-07): drop them. The publisher removes every
current-season hold whose player has no contract season in the season before
(checked against the June 5 contract release), from both the live and the
baseline hold lists, and lowers that team's total salary by the removed
amounts (`withoutStaleCapHolds` in `scripts/architect/worldPackageCorrections.ts`).
Cap space is unchanged: the package's cap space is the cap minus player
salaries and never included holds.
Later-season holds are not touched. At the first run this removed 92 holds
(about $281M across the league) and kept 16.

## Rights for this season's cap holds

Each current-season cap hold gets a rights record in the starting data, so its
Bird rights and amount follow the CBA instead of showing "Needs input"
(`scripts/architect/startingRights.ts`, applied by the publisher). Facts:

- teams in each of the last three seasons and transactions over them, from
  the NBA's records (`buildNbaHoldRights.cli.ts` ->
  `scripts/architect/data/nba-hold-rights-<date>.json`). Rights follow a team
  through trades. A claim starts service with the claiming team. A fresh
  signing after clearing waivers starts it over even with the same team.
- last contract and salary: the June 5 contract release;
- minimum and maximum salaries: the official 2026-27 minimum scale and the
  published cap.

Owner decisions (2026-12-07): a signing bonus or earned bonus the salary
source does not list is taken as $0 and shown as an assumption (an amber `*`
and a hover note on the hold). The Estimated Average Player Salary is not
published; a Full Bird hold whose amount depends on it stays "Needs input"
(a figure of $15,163,000 appears on third-party sites but not in the NBA's
release, so it is not used).

The June 5 release predates option and qualifying offer decisions. For a
prior minimum contract, a reviewed unrestricted expiry in the hold file can
confirm that only one season took effect. Keep these sourced `reviewedExpiry`
entries when rebuilding the NBA team and transaction facts. The publisher
checks the contract, last NBA transaction and current team books. A missing
decision or a conflicting hold stays "Needs input".

Not built (hold stays "Needs input"): restricted free agents (their amount
needs Qualifying Offer rules, CBA2-C01.7), players whose last contract was
Two-Way, players whose last contract does not end with last season, and
players with unknown years of service. At the first run: 7 of 16 holds
governed; 3 wait on the average salary; 6 not built.

A Season whose cap hold has no governed amount shows its Team Salary as
"Needs input" everywhere it appears: the Full Cap Table, the team header, the
Cap Sheet and the League page, with the player named on hover. One shared
check decides this (`src/features/architect/utils/governedCapHoldNeedsInput.ts`);
the salary site's own hold figure is not used in its place. Trade checks still
read the stored hold amount; that is a separate question.

Rights records name their World: the starting data carries a placeholder
that World and Sandbox creation replace (`withWorldRightsLedger`).
