/**
 * Step 2 of the data refresh (owner, December 8): rebuild the teams the NBA's
 * moves touched. Recheck in-season team reports for later changes to the
 * charge for a contract already on (or already off) the roster.
 *
 * For each touched team: its team page and every rostered player's page are
 * collected and read with the existing parsers; the team is rebuilt with the
 * same builder as the November 14 package (buildSimulationTeam), carrying
 * forward the hand-reconciled facts (unsigned first-round picks, RFA tenders,
 * a corrected hard cap). A team is refused unless its rebuilt Team Salary
 * equals the page's own Team Salary total. The newly collected player pages
 * become a new version of the contract release (newest observation wins), and
 * the package and draft data move to the refresh date. Untouched teams keep
 * their records. Reviewed pick details are matched to the move feed;
 * any other pick moves remain visible for input.
 */
import { activeSigningChecks, changedTeamCharges, paidTenDayContract, paidTenDaySigning, reconcilePlayerCharge, reconcileRosterCharges, type RosterCheck } from './refreshRosterCharges';
import { validateGovernedDraftBaseline } from '@/features/architect/utils/governedDraftWorld.validation';
import { atSnapshotDate, pendingPickNote, refreshDraftRights } from './startingDraftRights';
import { createHash } from 'node:crypto';
import { parseTeamHtml } from '../../team-scrape/team-data/scripts/parse_team';
import { buildMaintenanceTeam } from '../../team-scrape/shared/firestore_staging/scripts/stage_team';
import { parsePlayer, parseTenDayHistory } from '../../player-scrape/contracts/scripts/parse_player';
import {
  assertSameSeasonHardCap,
  contractSigningTeam,
  readHardCapLabel,
  signingHardCapTriggers,
} from '../../src/features/architect/utils/simulationHardCap';
import { buildSimulationTeam } from '../../src/features/architect/utils/simulationFinancialInputs';
import { prepareSimulationFinancialBaseline } from '../../src/features/architect/utils/prepareSimulationFinancialBaseline';
import {
  buildContractSourceRelease,
  contractSourceReleaseDigestMaterial,
} from '../../src/features/architect/utils/contractSource/contractSourceReleaseBuilder';
import { verifyContractSourceRelease } from '../../src/features/architect/utils/contractSource/contractSourceRelease';
import { canonicalStringify } from '../../functions/src/architect/trustedContractBaseline';
import type { ContractSourceRelease } from '../../src/schemas/contractSourceRelease';
import {
  decideYearsOfService,
  fetchRegularSeasons,
  loadNbaIndex,
  matchNbaId,
} from './nbaYearsOfService';
import {
  NBA_MOVEMENT_COVERAGE_START,
  fetchExtensionAwards,
  fetchTeamSeasons,
  matchingSigning,
  possibleSeasonCount,
  transactionsByPlayer,
  type MovementRow,
  type SeasonWindow,
} from './nbaContractHistory';
import type { NbaContractHistoryFile } from './contractExtensionEvidence';
import { newMovesSince, teamsTouchedBy, unreflectedMoves, type NewMove } from './nbaNewMoves';
import type { YearsOfServiceRecord } from './worldPackageCorrections';

type Json = Record<string, unknown>;
type Doc = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- parser output

export const SALARY_SITE = 'https://www.salaryswish.com';
export const SALARY_TEAM_SLUGS: Readonly<Record<string, string>> = Object.freeze({
  ATL: 'hawks', BOS: 'celtics', BKN: 'nets', CHA: 'hornets', CHI: 'bulls',
  CLE: 'cavaliers', DAL: 'mavericks', DEN: 'nuggets', DET: 'pistons', GSW: 'warriors',
  HOU: 'rockets', IND: 'pacers', LAC: 'clippers', LAL: 'lakers', MEM: 'grizzlies',
  MIA: 'heat', MIL: 'bucks', MIN: 'timberwolves', NOP: 'pelicans', NYK: 'knicks',
  OKC: 'thunder', ORL: 'magic', PHI: 'sixers', PHX: 'suns', POR: 'trailblazers',
  SAC: 'kings', SAS: 'spurs', TOR: 'raptors', UTA: 'jazz', WAS: 'wizards',
});

const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const slugOf = (url: unknown) => String(url ?? '').match(/\/players\/([a-z0-9-]+)/)?.[1];

type Observation = ContractSourceRelease['observations'][number];

/** Every player the project knows, by ID, with his salary-site page (exact matching). */
export function playerIdentityIndex(observationSets: readonly (readonly Observation[])[]) {
  const index: Record<string, { fullName: string; salarySwishSlug?: string }> = {};
  for (const observations of observationSets)
    for (const observation of observations) {
      const doc = JSON.parse(observation.artifactContent) as Doc;
      index[observation.playerId] = {
        fullName: String(doc.displayName ?? observation.playerId),
        ...(slugOf(doc.source?.playerPageUrl) ? { salarySwishSlug: slugOf(doc.source.playerPageUrl) } : {}),
      };
    }
  return index;
}

/** A corrected hard cap the November 14 build reconciled, carried forward. */
function carriedHardCapCorrection(team: Json) {
  const triggeredBy = String(team.hardCapTriggeredBy ?? '');
  const level = team.hardCapLevel as 'firstApron' | 'secondApron' | undefined;
  if (!level || !triggeredBy || triggeredBy.startsWith('SIMULATION: source snapshot hard-cap label'))
    return undefined;
  return { level, evidence: triggeredBy.replace(/^SIMULATION:\s*/, '') };
}

export const STALE_HOLD_PREFIX = 'tmp_stale_hold_';

/** Last name and the first name's first three letters (Zach/Zack), for "First Last" or "Last, First"; suffixes ignored. */
function nameKey(name: string): string | null {
  const [last, first] = name.includes(',') ? name.split(',').map((part) => part.trim()) : [name.trim().split(/\s+/).slice(1).join(' '), name.trim().split(/\s+/)[0]];
  const words = (last ?? '').toLowerCase().replace(/[^a-z\s-]/g, '').split(/[\s-]+/).filter((word) => word && !/^(jr|sr|ii|iii|iv|v)$/.test(word));
  const start = (first ?? '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);
  return words.length && start ? `${words[words.length - 1]}:${start}` : null;
}

/**
 * A current-Season cap hold on a team page for a player the project has no
 * record of had no contract last Season (every such contract is in the June 5
 * release, whose players are all in the index). The publisher's existing rule
 * (withoutStaleCapHolds) removes it and lowers Team Salary by its amount, as
 * it did for the November 14 package; until then it gets a placeholder ID.
 * Any other unidentified hold, or a hold for another Season, stops the run.
 */
export function placeholderStaleHolds(args: { raw: Doc; index: Record<string, unknown>; season: string; asOf: string; current: Doc }) {
  const { raw, index, season, asOf, current } = args;
  const holds: { playerId: string; playerName: string }[] = [];
  for (const hold of (raw.capHolds ?? []) as Doc[]) {
    try {
      buildMaintenanceTeam({ ...raw, roster: [], deadCap: [], capHolds: [hold] } as never, index as never, season, asOf, current as never);
    } catch (error) {
      if (!/Unresolved team player identity in capHold/.test(String(error)) || (hold.season ?? season) !== season) throw error;
      const playerName = String(hold.displayName);
      // A known player under another spelling (Zach/Zack, a suffix) must not be
      // dropped as stale: the same last name and first three letters stop the run.
      const key = nameKey(playerName);
      const lookalike = Object.entries(index).find(([, entry]) => nameKey(String((entry as Doc)?.fullName ?? '')) === key);
      if (key && lookalike)
        throw new Error(`${playerName}: unidentified cap hold looks like known player ${lookalike[0]}; add a name override instead of dropping it.`);
      holds.push({ playerId: `${STALE_HOLD_PREFIX}${playerName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, playerName });
    }
  }
  return holds;
}

/**
 * The release after a refresh holds a contract record for every rostered
 * player and for no one else. Only players on a rebuilt roster may get a
 * different record: a player who left a team and is on no roster drops out
 * (a free agent's page shows no current contract, and read as one it gives
 * his oldest deal), and an untouched player's record is unchanged.
 */
export function assertReleaseMatchesRosters(args: {
  before: readonly { playerId: string; contractId: string }[];
  after: readonly { playerId: string; contractId: string }[];
  rostered: ReadonlySet<string>;
  rebuiltPlayers: ReadonlySet<string>;
}) {
  const contractsOf = (records: readonly { playerId: string; contractId: string }[]) => {
    const byPlayer = new Map<string, string[]>();
    for (const record of records) byPlayer.set(record.playerId, [...(byPlayer.get(record.playerId) ?? []), record.contractId]);
    return new Map([...byPlayer].map(([playerId, ids]) => [playerId, ids.sort().join('|')]));
  };
  const was = contractsOf(args.before);
  const now = contractsOf(args.after);
  const withoutRecord = [...args.rostered].filter((playerId) => !now.has(playerId)).sort();
  const notRostered = [...now.keys()].filter((playerId) => !args.rostered.has(playerId)).sort();
  const changed = [...now]
    .filter(([playerId, ids]) => was.get(playerId) !== ids && !args.rebuiltPlayers.has(playerId))
    .map(([playerId]) => playerId)
    .sort();
  const problems = [
    withoutRecord.length ? `rostered with no contract record: ${withoutRecord.join(', ')}` : '',
    notRostered.length ? `contract records for players on no roster: ${notRostered.join(', ')}` : '',
    changed.length ? `records changed for players not on a rebuilt roster: ${changed.join(', ')}` : '',
  ].filter(Boolean);
  if (problems.length) throw new Error(`The contract release does not match the rosters: ${problems.join('; ')}.`);
}

/**
 * Players who join the Sandbox free-agent pool at a refresh: they left a
 * rebuilt team, are on no roster now, and their latest NBA move is a waiver.
 * Anyone else who left (retired, overseas, unknown) is reported, not added.
 */
export function waivedFreeAgents(args: {
  /** Player and the rebuilt team he left. */
  left: readonly { playerId: string; team: string }[];
  rosters: Readonly<Record<string, readonly { playerId: string; name: string }[]>>;
  moves: readonly NewMove[];
  nbaIdOf: ReadonlyMap<string, number>;
  names: ReadonlyMap<string, string>;
}): { added: { playerId: string; displayName: string; lastTeam: string }[]; notAdded: string[] } {
  const rostered = new Set(Object.values(args.rosters).flat().map((player) => player.playerId));
  // The latest day's moves decide; a day that holds a waiver and anything else
  // (signed and waived the same day: the feed has no time) is not a clear waiver.
  const latestDay = new Map<number, { date: string; kinds: Set<string> }>();
  for (const move of args.moves) {
    if (!move.nbaPlayerId || move.kind === 'other') continue;
    const seen = latestDay.get(move.nbaPlayerId);
    if (!seen || move.date > seen.date) latestDay.set(move.nbaPlayerId, { date: move.date, kinds: new Set([move.kind]) });
    else if (move.date === seen.date) seen.kinds.add(move.kind);
  }
  const latestKind = new Map(
    [...latestDay].map(([nbaId, day]) => [nbaId, day.kinds.size === 1 ? [...day.kinds][0] : 'mixed'] as const)
  );
  const added: { playerId: string; displayName: string; lastTeam: string }[] = [];
  const notAdded: string[] = [];
  for (const { playerId, team } of [...args.left].sort((a, b) => a.playerId.localeCompare(b.playerId))) {
    if (rostered.has(playerId) || added.some((player) => player.playerId === playerId)) continue;
    const nbaId = args.nbaIdOf.get(playerId);
    if (nbaId && latestKind.get(nbaId) === 'waived')
      added.push({ playerId, displayName: args.names.get(playerId) ?? playerId, lastTeam: team });
    else notAdded.push(playerId);
  }
  return { added, notAdded };
}

export type TeamRefreshReport = {
  teamCode: string;
  joined: string[];
  left: string[];
  deadMoneyAdded: string[];
  teamSalaryBefore: number | null;
  sourceTeamSalaryBeforeCorrections: number;
  pagesCollected: number;
  /** Current-Season holds for players with no contract last Season; the publisher removes them. */
  staleCapHolds: string[];
};

export type FetchPage = (url: string) => Promise<string>;

/**
 * Rebuilds `teams` in the financial package from today's pages. Returns the
 * new package (contract release version +1, dated `asOf`) and per-team reports.
 */
export async function refreshTeams({
  financial,
  priorObservations,
  teams,
  asOf,
  fetchPage,
  unchangedEvidence,
  recheck = [],
  tenDays,
  onlyIfChanged = false,
  signingMoves = [],
  nbaFacts = {},
}: {
  /** Teams with in-season activity whose reported charges can settle later. */
  recheck?: readonly string[];
  tenDays?: ReadonlyMap<string, NewMove>;
  onlyIfChanged?: boolean;
  signingMoves?: NewMove[];
  nbaFacts?: Record<string, Partial<NbaPlayerFacts>>;
  /**
   * Why every other team is still current, e.g. "NBA player-movement feed
   * sha256:… lists no move for this team from 2026-11-14 through 2026-12-08".
   * Their dated SIMULATION assumption moves to the refresh date citing it.
   */
  unchangedEvidence: string;
  /** The current published financial package. */
  financial: Json;
  /** Older releases' observations (e.g. June 5), used only to match players. */
  priorObservations: readonly Observation[];
  teams: readonly string[];
  /** The refresh instant, ISO UTC. */
  asOf: string;
  fetchPage: FetchPage;
}): Promise<{ financial: Json; reports: TeamRefreshReport[]; contractsDropped: string[]; droppedProfiles: Record<string, Doc> } | null> {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(asOf)) throw new Error(`Bad refresh time: ${asOf}`);
  const packaged = financial.contractRelease as { descriptor: Json; artifact: string };
  const base = JSON.parse(packaged.artifact) as ContractSourceRelease;
  if (asOf <= base.effectiveAt) throw new Error('The refresh must be later than the current data.');
  const season = String(financial.seasonId);
  const index = playerIdentityIndex([priorObservations, base.observations]);
  const newest = new Map<string, Doc>();
  for (const observation of [...base.observations].sort((a, b) => a.observedAt.localeCompare(b.observedAt)))
    newest.set(observation.playerId, JSON.parse(observation.artifactContent));
  const currentTeams = financial.teams as Record<string, Json>;
  const added: Observation[] = [];
  const rebuilt: Record<string, Json> = {};
  const reports: TeamRefreshReport[] = [];

  // `record`: a rostered player's page becomes a contract record; a page read
  // only for dead money does not (he may now be under contract elsewhere).
  const touched = new Set([...teams, ...recheck]);
  const checks = activeSigningChecks(nbaFacts, signingMoves, touched);
  const pagesByTeam = new Map<string, Awaited<ReturnType<typeof parseTeamHtml>>>();
  for (const teamCode of [...touched].sort()) {
    const slug = SALARY_TEAM_SLUGS[teamCode];
    if (!slug || !currentTeams[teamCode]) throw new Error(`Unknown team: ${teamCode}`);
    const url = `${SALARY_SITE}/teams/${slug}`;
    pagesByTeam.set(teamCode, await parseTeamHtml(await fetchPage(url), { team: teamCode, season, asOf, url, collectCharges: true }));
  }
  const rerouted = reconcileRosterCharges(pagesByTeam, checks);
  const required = new Set(teams);
  for (const { team, reportedTeam } of checks) {
    if (!required.has(team) && !required.has(reportedTeam)) continue;
    required.add(team);
    required.add(reportedTeam);
  }
  // Only collect player pages if a move is missing or the team page now
  // reports different charges. Unchanged summaries require no writes.
  for (const [code, page] of pagesByTeam) {
    if (!required.has(code) && !changedTeamCharges(page, currentTeams[code], newest, tenDays))
      pagesByTeam.delete(code);
  }
  if (onlyIfChanged && !pagesByTeam.size) return null;
  const collectPlayer = async (playerId: string, teamCode: string, url: string, record = true) => {
    const html = await fetchPage(url);
    const capturedAt = new Date();
    const doc = (await parsePlayer(html, {
      playerId,
      sourceUrl: url,
      ...(teamCode === 'FREE' ? {} : { teamCode }),
      asOf: new Date(asOf),
      capturedAt,
    })) as Doc;
    if (!record) return doc;
    const row = pagesByTeam.get(teamCode)?.roster.find(entry => entry.sourceUrl === url);
    if (!row) throw new Error(`${teamCode}: no roster row for ${playerId}`);
    reconcilePlayerCharge(row, doc, season, rerouted.get(url));
    const artifactContent = JSON.stringify(doc);
    const artifactSha256 = sha(artifactContent);
    added.push({
      observationId: `salaryswish:${playerId}:${artifactSha256.slice(-20)}`,
      artifactPath: `refresh-${asOf.slice(0, 10)}/players/${playerId}.json`,
      artifactSha256,
      sourceProvider: 'SalarySwish',
      sourceRecordVersion: String(doc.version ?? '1.0'),
      observedAt: capturedAt.toISOString(),
      playerId,
      teamId: String(doc.teamCode ?? teamCode ?? 'FREE'),
      artifactContent,
    });
    return doc;
  };

  for (const [teamCode, page] of pagesByTeam) {
    const current = currentTeams[teamCode];
    const raw = page as Doc;
    // A player new to the project gets his ID from his page address, as the
    // existing IDs were made; an ID already held by another page stops the run.
    for (const entry of [...(raw.roster ?? []), ...(raw.deadCap ?? [])] as Doc[]) {
      const pageSlug = slugOf(entry.sourceUrl);
      if (!pageSlug || Object.values(index).some((value) => value.salarySwishSlug === pageSlug)) continue;
      const newId = pageSlug.replace(/-/g, '_');
      if (index[newId]) throw new Error(`${teamCode}: new player ${pageSlug} collides with existing ID ${newId}.`);
      const [last, first] = String(entry.displayName ?? '').split(', ');
      index[newId] = { fullName: first ? `${first} ${last}` : String(entry.displayName ?? newId), salarySwishSlug: pageSlug };
    }
    const staleHolds = placeholderStaleHolds({ raw, index, season, asOf, current });
    const retainedForPage = { ...current, capHolds: [...((current.capHolds as Doc[]) ?? []), ...staleHolds] };
    const baseDoc = buildMaintenanceTeam(raw as never, index as never, season, asOf, retainedForPage as never) as Doc;
    let pages = 1;

    // Every rostered player's page: the team is rebuilt from today's source only.
    const urlById = new Map<string, string>();
    for (const entry of raw.roster ?? []) {
      const matched = Object.entries(index).find(([, value]) => value.salarySwishSlug && value.salarySwishSlug === slugOf(entry.sourceUrl));
      if (matched) urlById.set(matched[0], String(entry.sourceUrl));
    }
    const releaseDocs: Record<string, Doc> = {};
    for (const playerId of baseDoc.roster as string[]) {
      const playerUrl =
        urlById.get(playerId) ??
        `${SALARY_SITE}/players/${index[playerId]?.salarySwishSlug ?? playerId.replace(/_/g, '-')}`;
      releaseDocs[playerId] = await collectPlayer(playerId, teamCode, playerUrl);
      pages += 1;
    }
    // A later team report alone cannot replace contract terms. Its new
    // figures must also agree with the newly collected player pages.
    if (!required.has(teamCode)) {
      const refreshed = {
        players: Object.keys(releaseDocs).map((id) => ({ id })),
        deadCap: baseDoc.deadCap,
      };
      if (changedTeamCharges(page, refreshed, new Map(Object.entries(releaseDocs))))
        throw new Error(teamCode + ': changed charges not confirmed by current player pages');
    }
    // The source can flag an expired Ten-Day even if the NBA movement
    // is missing. Never fall back to the player's oldest deal in that case.
    const tenDayRows = new Map<string, number>();
    const currentCharges = page.deadCap.filter(row => row.amountByYear.some(r => r.season === season));
    for (const row of currentCharges) {
      if (!row.tenDay) continue;
      const slug = slugOf(row.sourceUrl);
      const amount = row.amountByYear.find(r => r.season === season)?.amount;
      // The financial builder accepts one contract per former player. Never
      // apply that deal to another current charge for the same player.
      if (!slug || !amount || currentCharges.filter(r => slugOf(r.sourceUrl) === slug).length !== 1)
        throw new Error(teamCode + ': ambiguous Ten-Day charge');
      tenDayRows.set(slug, amount);
    }
    const deadMoneyDocs: Record<string, Doc> = {};
    const departures = new Set<string>(required.has(teamCode) ? [] :
      (current.players as Doc[]).map(p => p.id).filter(id => !releaseDocs[id])
    );
    for (const entry of (baseDoc.deadCap ?? []) as Doc[]) {
      const playerId = String(entry.playerId);
      const retained = newest.get(playerId);
      const amount = entry.amountByYear?.find((row: Doc) => row.season === season)?.amount;
      if (!amount) continue;
      const slug = index[playerId]?.salarySwishSlug;
      const signings = paidTenDaySigning(signingMoves, teamCode, entry.playerName, !!slug && tenDayRows.get(slug) === amount);
      if (signings.length) {
        if (!slug) throw new Error(teamCode + ': missing paid contract page for ' + playerId);
        const history = parseTenDayHistory(await fetchPage(`${SALARY_SITE}/players/${slug}`));
        const contract = paidTenDayContract(history, signings, season, amount, asOf);
        if (departures.has(playerId) &&
            Date.parse(tenDays?.get(playerId)?.date ?? '') !== Date.parse(contract.signingDate + ' UTC'))
          throw new Error(teamCode + ': departure is not the confirmed expired signing for ' + playerId);
        tenDayRows.delete(slug);
        departures.delete(playerId);
        deadMoneyDocs[playerId] = { ...retained, contract };
        pages += 1;
      } else if (retained) deadMoneyDocs[playerId] = retained;
      else if (index[playerId]?.salarySwishSlug) {
        deadMoneyDocs[playerId] = await collectPlayer(
          playerId,
          'FREE',
          `${SALARY_SITE}/players/${index[playerId].salarySwishSlug}`,
          false
        );
        pages += 1;
      }
    }

    if (tenDayRows.size)
      throw new Error(teamCode + ': unconfirmed Ten-Day charge');
    if (departures.size)
      throw new Error(teamCode + ': missing expiry evidence for ' + [...departures].join(', '));
    const inputs = current.salaryBookInputs as Doc;
    const tender = (inputs.apronAdjustments?.lineItems ?? []).find((item: Doc) =>
      /restricted-free-agent-tenders/.test(String(item.id))
    );
    if (!tender) throw new Error(`${teamCode}: no reconciled RFA tender line to carry forward.`);
    const built = await buildSimulationTeam({
      teamCode,
      asOf,
      salaryCapYear: Number(season.slice(0, 4)) + 1,
      baseDoc: baseDoc as never,
      releaseDocs,
      baseOnlyDocs: {},
      deadMoneyDocs,
      currentSeasonState: {
        unsignedFirstRoundPickState: inputs.unsignedFirstRoundPickState,
        restrictedFreeAgentTender: { amount: tender.amount, evidenceReference: tender.source.reference },
        hardCapCorrection: carriedHardCapCorrection(current),
      },
      assumption: {
        checkedAt: asOf,
        evidenceReferences: [`salary-site team and player pages collected ${asOf}`],
      },
    });
    const pageTeamSalary = Number(raw.totals?.totalSalary);
    if (built.report.teamSalary !== pageTeamSalary)
      throw new Error(
        `${teamCode}: rebuilt Team Salary ${built.report.teamSalary} does not match the page's ${pageTeamSalary}.`
      );
    const id = (value: unknown) => String(typeof value === 'string' ? value : (value as Doc)?.id ?? (value as Doc)?.playerId);
    const before = new Set(((current.roster as unknown[]) ?? []).map(id));
    const after = new Set((baseDoc.roster as string[]) ?? []);
    const deadBefore = (current.deadCap as Doc[]) ?? [];
    rebuilt[teamCode] = built.team as unknown as Json;
    assertSameSeasonHardCap(teamCode, current.hardCapLevel, rebuilt[teamCode].hardCapLevel);
    reports.push({
      teamCode,
      joined: [...after].filter((playerId) => !before.has(playerId)).sort(),
      left: [...before].filter((playerId) => !after.has(playerId)).sort(),
      deadMoneyAdded: ((baseDoc.deadCap ?? []) as Doc[])
        .filter((entry) => !deadBefore.some((prior) =>
          prior.playerId === entry.playerId ||
          (String(prior.playerId).startsWith('tmp_') && prior.playerName === entry.playerName)
        ))
        .map((entry) => String(entry.playerId)),
      teamSalaryBefore: Number((current.totals as Doc)?.totalSalary ?? NaN) || null,
      sourceTeamSalaryBeforeCorrections: built.report.teamSalary,
      pagesCollected: pages,
      staleCapHolds: staleHolds.map((hold) => hold.playerName),
    });
  }

  // A traded player's signing is no longer in the original team's roster
  // check. Check the actual signer against the completed books, even when
  // it was rebuilt after the destination or wasn't touched this run.
  for (const observation of added) {
    const doc = JSON.parse(observation.artifactContent) as Doc;
    const signer = contractSigningTeam(doc, observation.teamId);
    if (signer === observation.teamId) continue;
    const triggers = signingHardCapTriggers({ [observation.playerId]: doc }, season);
    if (triggers.length && readHardCapLabel((rebuilt[signer] ?? currentTeams[signer])?.hardCapLevel) !== 'firstApron')
      throw new Error(`${signer}: missing first-apron hard cap after signing ${triggers.join(', ')}.`);
  }

  // The release holds the contracts of rostered players only, as the
  // November 14 release did: a player now on no roster (waived, released)
  // has no contract to hold, so his observations drop out. His dead money
  // stays on the team's page.
  const rosteredAfter = new Set(
    Object.entries(currentTeams).flatMap(([code, team]) =>
      (((rebuilt[code] ?? team).players as Doc[]) ?? []).map((player) => String(player.id ?? player.playerId))
    )
  );
  const leftTheLeague = [...new Set(base.observations.map((observation) => observation.playerId))]
    .filter((playerId) => !rosteredAfter.has(playerId))
    .sort();
  // Their last page (bio, team) for the free-agent pool.
  const droppedProfiles: Record<string, Doc> = {};
  for (const observation of [...base.observations].sort((a, b) => a.observedAt.localeCompare(b.observedAt)))
    if (!rosteredAfter.has(observation.playerId)) droppedProfiles[observation.playerId] = JSON.parse(observation.artifactContent) as Doc;

  // The next contract release: every earlier observation of a rostered player plus today's pages.
  const limitations = [...base.source.limitations];
  const input = {
    releaseId: base.releaseId,
    releaseVersion: base.releaseVersion + 1,
    supersedes: { releaseId: base.releaseId, releaseVersion: base.releaseVersion, releaseDigest: base.releaseDigest },
    effectiveAt: asOf,
    salaryCapYear: base.salaryCapYear,
    observations: [...base.observations.filter((observation) => rosteredAfter.has(observation.playerId)), ...added],
    ...(base.supplements ? { supplements: base.supplements } : {}),
    sourceDescription: { retainedCorpus: base.source.retainedCorpus, limitations },
  };
  const releaseDigest = `sha256:${createHash('sha256')
    .update(canonicalStringify(contractSourceReleaseDigestMaterial(input) as never))
    .digest('hex')}`;
  const next = buildContractSourceRelease({ ...input, releaseDigest });
  await verifyContractSourceRelease(next, next);
  const rebuiltPlayers = new Set(
    Object.values(rebuilt).flatMap((team) => ((team.players as Doc[]) ?? []).map((player) => String(player.id ?? player.playerId)))
  );
  assertReleaseMatchesRosters({ before: base.records, after: next.records, rostered: rosteredAfter, rebuiltPlayers });

  // Retain teams with no missing move or revised in-season charge.
  const restamped: Record<string, Json> = {};
  for (const [code, team] of Object.entries(currentTeams)) {
    if (rebuilt[code]) continue;
    const inputs = team.salaryBookInputs as Doc;
    const assumption = inputs.simulationAssumptions as Doc;
    restamped[code] = {
      ...team,
      salaryBookInputs: {
        ...inputs,
        simulationAssumptions: {
          ...assumption,
          asOfDate: asOf.slice(0, 10),
          checkedAt: asOf,
          evidenceReferences: [
            ...(assumption.evidenceReferences as string[]),
            unchangedEvidence.replace('this team', code),
          ],
        },
      },
    };
  }
  const teamsAfter = { ...restamped, ...rebuilt };
  const prepared = (await prepareSimulationFinancialBaseline({
    asOf,
    seasonId: season,
    teams: teamsAfter as never,
    financialInputs: Object.fromEntries(
      Object.entries(teamsAfter).map(([code, team]) => [code, (team as Json).salaryBookInputs])
    ) as never,
    contractRelease: next,
  })) as unknown as Json;
  return { financial: prepared, reports, contractsDropped: leftTheLeague, droppedProfiles };
}

/** The date pick ownership was last checked (the draft package's own label, else its date). */
export function picksCheckedThrough(draftBytes: Buffer): string {
  const draft = JSON.parse(draftBytes.toString('utf8')) as Json;
  return String(
    (draft.assumptions as { id: string; statement: string }[])
      .find((entry) => entry.id === 'picks-not-rechecked')
      ?.statement.match(/as of (\d{4}-\d{2}-\d{2})/)?.[1] ?? String(draft.asOf).slice(0, 10)
  );
}

export function redateDraftPackage(
  draftBytes: Buffer,
  asOf: string,
  pickMovesNotApplied: readonly string[] = [],
  reviewedDraft?: Json
): Buffer {
  const draft = atSnapshotDate(reviewedDraft ?? JSON.parse(draftBytes.toString('utf8')), asOf);
  const checkedThrough = picksCheckedThrough(draftBytes);
  const assumptions = (draft.assumptions as { id: string; statement: string }[]).filter(
    (entry) => entry.id !== 'picks-not-rechecked' && !entry.id.startsWith('pending-pick-')
  );
  assumptions.push({
    id: 'picks-not-rechecked',
    statement: `Starting pick rights as of ${checkedThrough}, updated for reviewed trades only. ${pickMovesNotApplied.length
      ? 'Unapplied moves are listed separately.' : 'No other reported pick moves are pending.'}`,
  }, ...[...new Set(pickMovesNotApplied)].map(pendingPickNote));
  const checked = validateGovernedDraftBaseline({ ...draft, assumptions });
  return Buffer.from(canonicalStringify(checked as never));
}

/** NBA facts for players new since the November 14 files (scripts/architect/data/nba-new-player-facts.json). */
export type NbaPlayerFacts = {
  nbaId: number;
  rosterCheck?: RosterCheck;
  /** Regular seasons played through the file's throughSeason (playercareerstats). */
  regularSeasons: string[];
  awards: { season: string; award: 'MVP' | 'DPOY' | 'ALL_NBA' }[];
  teamSeasons: Record<string, string[]>;
};
export const NBA_FACTS_PATH = 'scripts/architect/data/nba-new-player-facts.json';
export type NbaFactsFile = { throughSeason: string; checkedAt: string; players: Record<string, Partial<NbaPlayerFacts>> };

/**
 * NBA stats for new players: the committed facts first, then stats.nba.com.
 * Its stats API does not answer GitHub's servers, so after the first failure
 * in a run it is not called again, and players without facts get null with
 * the reason ("needs input"). Facts fetched here are added to `facts`.
 */
export function nbaStatsSource(facts: Record<string, Partial<NbaPlayerFacts>> = {}) {
  let down = false;
  return {
    facts,
    get down() {
      return down;
    },
    async attempt<T>(lookup: () => Promise<T>): Promise<T | null> {
      if (down) return null;
      try {
        return await lookup();
      } catch {
        down = true;
        return null;
      }
    },
  };
}
export type NbaStatsSource = ReturnType<typeof nbaStatsSource>;

type LeagueGameDays = {
  firstGameDays: Record<string, string>;
  lastGameDays?: Record<string, string>;
};

/** Missing even one season makes the transaction upper bound unusable. */
function completedSeasonWindows(gameDays: LeagueGameDays | undefined, throughSeason: string) {
  if (!gameDays?.firstGameDays || !gameDays.lastGameDays) return null;
  const validDay = (day: string, year: number) =>
    day?.startsWith(`${year}-`) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
  const windows: Record<string, SeasonWindow> = {};
  const firstYear = Number(NBA_MOVEMENT_COVERAGE_START.slice(0, 4));
  for (let year = firstYear; year <= Number(throughSeason.slice(0, 4)); year++) {
    const season = `${year}-${String(year + 1).slice(2)}`;
    const first = gameDays.firstGameDays[season];
    const last = gameDays.lastGameDays[season];
    if (!validDay(first, year) || !validDay(last, year + 1)) return null;
    windows[season] = { first, last };
  }
  return windows[throughSeason] ? windows : null;
}

/**
 * Years of service for rostered players the years-of-service file lacks
 * (new to the league data since it was built), by the same one rule
 * (nbaYearsOfService.ts): the NBA's regular seasons through the last
 * completed season against the salary site's count. Unsettled players get
 * null with the reason, like every other player.
 */
export async function yearsOfServiceForNewPlayers({
  financial,
  known,
  knownNbaIds,
  throughSeason,
  rows = [],
  throughDate,
  gameDays,
  stats = nbaStatsSource(),
}: {
  financial: Json;
  known: ReadonlySet<string>;
  knownNbaIds: Readonly<Record<string, string>>;
  /** The last completed season, e.g. "2025-26" for 2026-27 data. */
  throughSeason: string;
  /** The move feed: a new player's signing row names his NBA ID. */
  rows?: readonly MovementRow[];
  throughDate?: string;
  gameDays?: LeagueGameDays;
  stats?: NbaStatsSource;
}): Promise<(YearsOfServiceRecord & { nbaId: number | null })[]> {
  const records: (YearsOfServiceRecord & { nbaId: number | null })[] = [];
  let index: Awaited<ReturnType<typeof loadNbaIndex>> | null | undefined;
  const draftSeasonYear = Number(throughSeason.slice(0, 4)) + 1;
  const windows = completedSeasonWindows(gameDays, throughSeason);
  // The transaction feed starts July 2015. A truncated feed cannot prove
  // the absence of a prior contract, even for a player with no NBA games.
  const moveDays = rows
    .map((row) => row.TRANSACTION_DATE.slice(0, 10))
    .filter((day) => throughDate && day <= throughDate);
  const transactions =
    windows && throughDate &&
    moveDays.includes(NBA_MOVEMENT_COVERAGE_START) &&
    moveDays.some((day) => day >= windows[throughSeason].last) &&
    Object.values(windows).every(({ first, last }) => moveDays.some((day) => day >= first && day <= last))
      ? transactionsByPlayer(rows, throughDate)
      : null;
  for (const team of Object.values(financial.teams as Record<string, Json>)) {
    for (const player of (team.players as Doc[]) ?? []) {
      const playerId = String(player.id ?? player.playerId);
      if (known.has(playerId) || records.some((record) => record.playerId === playerId)) continue;
      const bio = (player.bio ?? {}) as Doc;
      const salarySiteCount =
        Number.isInteger(bio.experience) && bio.experience >= 0 ? Number(bio.experience) : null;
      const draftYear = bio.draftYear == null ? null : String(bio.draftYear);
      const displayName = String(player.displayName ?? player.name ?? playerId);
      // A unique feed row naming him ("... signed guard Zack Austin to ...").
      const named = new Set(
        rows
          .filter(
            (row) =>
              Number(row.PLAYER_ID) > 0 &&
              // Roster names can be all capitals ("JOHN UKOMADU"); the feed's are not.
              ` ${row.TRANSACTION_DESCRIPTION.toLowerCase()} `.includes(` ${displayName.toLowerCase()} `)
          )
          .map((row) => Math.round(Number(row.PLAYER_ID)))
      );
      const listed = Number(knownNbaIds[playerId]) || Number(stats.facts[playerId]?.nbaId) || null;
      if (!listed && index === undefined) index = await stats.attempt(() => loadNbaIndex(throughSeason));
      const nbaId =
        listed ||
        (index ? matchNbaId({ displayName, draftYear }, index, null) : null) ||
        (named.size === 1 ? [...named][0] : null);
      if (!nbaId) {
        const status = index === null && !named.size ? 'nba-lookup-failed' : 'not-in-nba-index';
        records.push({ playerId, nbaId: null, ...decideYearsOfService({ nbaSeasons: null, salarySiteCount, status }) });
        continue;
      }
      const committed = stats.facts[playerId];
      let seasons: string[] | null = committed?.nbaId === nbaId && committed.regularSeasons ? committed.regularSeasons : null;
      if (!seasons) {
        seasons = (await stats.attempt(() => fetchRegularSeasons(nbaId)))?.filter((season) => season <= throughSeason) ?? null;
        if (seasons) stats.facts[playerId] = { ...stats.facts[playerId], nbaId, regularSeasons: seasons };
      }
      seasons = seasons?.filter((season) => season <= throughSeason) ?? null;
      records.push({
        playerId,
        nbaId,
        ...decideYearsOfService(
          seasons === null
            ? { nbaSeasons: null, salarySiteCount, status: 'nba-lookup-failed' }
            : {
                nbaSeasons: seasons.length,
                salarySiteCount,
                possibleSeasons: transactions && windows
                  ? possibleSeasonCount(transactions.get(nbaId) ?? [], seasons, windows)
                  : null,
                draftedThisSeason: Number(String(draftYear ?? '').slice(0, 4)) === draftSeasonYear,
              }
        ),
      });
    }
  }
  return records;
}

/**
 * The NBA contract history at the refresh date, for every rostered player.
 * Transactions come from the move feed through `throughDate` for everyone
 * (one download); awards and teams by season are season facts, fetched only
 * for players the earlier file lacks. Each contract is cross-checked against
 * the NBA signings as in buildNbaContractHistory.cli.ts.
 */
export async function refreshContractHistory({
  history,
  financial,
  rows,
  throughDate,
  nbaIds,
  stats = nbaStatsSource(),
}: {
  history: NbaContractHistoryFile & { throughSeason?: string };
  financial: Json;
  rows: readonly MovementRow[];
  throughDate: string;
  /** NBA IDs by player (history, years-of-service file, new players). */
  nbaIds: ReadonlyMap<string, number | null>;
  stats?: NbaStatsSource;
}): Promise<NbaContractHistoryFile & { throughSeason?: string }> {
  const throughSeason = String(history.throughSeason ?? '');
  if (!/^\d{4}-\d{2}$/.test(throughSeason)) throw new Error('The contract history file has no throughSeason.');
  const byPlayer = transactionsByPlayer(rows, throughDate);
  const release = JSON.parse((financial.contractRelease as { artifact: string }).artifact) as ContractSourceRelease;
  const contractsByPlayer = new Map<string, ContractSourceRelease['records']>();
  for (const record of release.records)
    contractsByPlayer.set(record.playerId, [...(contractsByPlayer.get(record.playerId) ?? []), record]);
  const earlier = new Map(history.players.map((player) => [player.playerId, player as Doc]));
  const players: Doc[] = [];
  for (const playerId of [...contractsByPlayer.keys()].sort()) {
    const before = earlier.get(playerId);
    const nbaId = (before?.nbaId as number | null | undefined) ?? nbaIds.get(playerId) ?? null;
    let awards = before?.awards ?? null;
    let teamSeasons = before?.teamSeasons ?? null;
    if (!before && nbaId) {
      const known = stats.facts[playerId];
      if (known?.nbaId === nbaId && known.awards && known.teamSeasons) {
        awards = known.awards;
        teamSeasons = known.teamSeasons;
      } else {
        const fetched = await stats.attempt(async () => ({
          awards: await fetchExtensionAwards(nbaId, throughSeason),
          teamSeasons: await fetchTeamSeasons(nbaId, throughSeason),
        }));
        awards = fetched?.awards ?? null;
        teamSeasons = fetched?.teamSeasons ?? null;
        if (fetched) stats.facts[playerId] = { ...stats.facts[playerId], nbaId, ...fetched };
        if (!stats.down) await new Promise((resolve) => setTimeout(resolve, 700));
      }
    }
    const transactions = nbaId ? byPlayer.get(nbaId) ?? [] : [];
    const contracts = (contractsByPlayer.get(playerId) ?? []).map((record) => {
      const terms = record.resultingState.terms as Doc;
      const signingDate = (terms.signingDate?.value as string | undefined) ?? null;
      const signing = matchingSigning(transactions, signingDate);
      const nbaExtension = signing?.contract === 'veteran-extension' || signing?.contract === 'rookie-scale-extension';
      return {
        contractId: record.contractId,
        signingDate,
        salarySiteExtension: Boolean(terms.isExtension),
        nbaSigning: signing ? { date: signing.date, team: signing.team, contract: signing.contract } : null,
        check: !signingDate
          ? 'no-signing-date'
          : !signing
            ? 'no-nba-signing'
            : Boolean(terms.isExtension) === nbaExtension
              ? 'agree'
              : 'kind-differs',
      };
    });
    const displayName =
      before?.displayName ??
      Object.values(financial.teams as Record<string, Json>)
        .flatMap((team) => (team.players as Doc[]) ?? [])
        .find((player) => String(player.id ?? player.playerId) === playerId)?.displayName ??
      playerId;
    players.push({ playerId, displayName, nbaId, transactions, awards, teamSeasons, contracts });
  }
  return {
    ...history,
    throughDate,
    checkedAt: throughDate,
    players: players as NbaContractHistoryFile['players'],
  };
}

type RostersByTeam = Record<string, { playerId: string; name: string }[]>;
const rostersOf = (package_: Json): RostersByTeam =>
  Object.fromEntries(
    Object.entries(package_.teams as Record<string, Doc>).map(([code, team]) => [
      code,
      ((team.players ?? []) as Doc[]).map((player) => ({
        playerId: String(player.id ?? player.playerId),
        name: String(player.displayName ?? player.name ?? ''),
      })),
    ])
  );

/**
 * Rostered players the current package has no NBA history for (an earlier
 * stats.nba.com outage left their awards and teams by season unknown) whose
 * committed facts now supply them. A run with no new moves still refreshes
 * for them; once applied, their history is in the package and they no
 * longer count.
 */
export function playersFactsCanComplete(
  financial: Json,
  facts: Record<string, Partial<NbaPlayerFacts>>,
  /** Facts the history builder would ignore never count, or a run would refresh every night. */
  ignored: { historyFilePlayers?: ReadonlySet<string>; nbaIdOf?: ReadonlyMap<string, number | null> } = {}
): string[] {
  const release = JSON.parse((financial.contractRelease as { artifact: string }).artifact) as ContractSourceRelease;
  const withHistory = new Set((release.supplements?.playerHistories ?? []).map((entry) => entry.playerId));
  const rostered = new Set(Object.values(rostersOf(financial)).flat().map((player) => player.playerId));
  return [...rostered]
    .filter((playerId) => !withHistory.has(playerId))
    // The history builder reuses a committed history entry and never reads facts for him.
    .filter((playerId) => !ignored.historyFilePlayers?.has(playerId))
    .filter((playerId) => {
      const known = facts[playerId];
      if (!(known?.nbaId && known.awards && known.teamSeasons)) return false;
      // Facts for a different NBA ID than the one on record are not used either.
      const onRecord = ignored.nbaIdOf?.get(playerId);
      return !onRecord || onRecord === known.nbaId;
    })
    .sort();
}

/**
 * The whole refresh for the publish job (`--refresh`). Reads the move feed a
 * week back from the data's date (a move the NBA posts late is still seen),
 * checks roster gaps and compares payroll reports for in-season moves.
 * Returns null when nothing changed. Otherwise adds new players'
 * years of service and the contract history at the refresh date, and then
 * requires every move in the window to show on the rebuilt rosters: if the
 * salary site has not caught up, it throws and nothing is published. With
 * `rebuild` it runs even without moves, so merged data reaches the snapshot.
 */
export async function refreshFromMoves(args: {
  financial: Json;
  draftBytes: Buffer;
  feedText: string;
  /** The refresh instant, ISO UTC. */
  asOf: string;
  fetchPage: FetchPage;
  yearsOfServiceFile: { throughSeason: string; players: { playerId: string; nbaId?: number | null }[] };
  gameDays?: LeagueGameDays;
  contractHistoryFile: NbaContractHistoryFile & { throughSeason?: string };
  nbaIdsCache: Record<string, string>;
  june5Observations: readonly Observation[];
  /** Committed NBA facts for new players (nba-new-player-facts.json); fetched ones are added. */
  nbaFacts?: Record<string, Partial<NbaPlayerFacts>>;
  /** The facts file's throughSeason; it must equal the data's. */
  nbaFactsThroughSeason?: string;
  /**
   * Rebuild even with no new moves: collected data or publishing code just
   * reached main (the job's push run), and the current snapshot must take it.
   * Unchanged team books do not require any new player pages.
   */
  rebuild?: boolean;
}) {
  const { financial, draftBytes, asOf } = args;
  if (args.nbaFactsThroughSeason && args.nbaFactsThroughSeason !== args.yearsOfServiceFile.throughSeason)
    throw new Error(
      `The NBA facts file is through ${args.nbaFactsThroughSeason}, the data through ${args.yearsOfServiceFile.throughSeason}; refresh the facts first.`
    );
  const stats = nbaStatsSource(args.nbaFacts);
  const rows = (JSON.parse(args.feedText) as { NBA_Player_Movement?: { rows?: MovementRow[] } }).NBA_Player_Movement?.rows;
  if (!Array.isArray(rows) || rows.length < 1000) throw new Error('The NBA movement feed came back empty or truncated.');
  const dataDay = String(financial.asOf).slice(0, 10);
  const since = new Date(Date.parse(`${dataDay}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const today = asOf.slice(0, 10);
  const moves = newMovesSince(rows, since);
  const idByNbaId = new Map<number, string>();
  for (const record of args.yearsOfServiceFile.players) if (record.nbaId) idByNbaId.set(record.nbaId, record.playerId);
  for (const player of args.contractHistoryFile.players as { playerId: string; nbaId?: number | null }[])
    if (player.nbaId) idByNbaId.set(player.nbaId, player.playerId);
  for (const [playerId, nbaId] of Object.entries(args.nbaIdsCache)) if (Number(nbaId)) idByNbaId.set(Number(nbaId), playerId);

  const pending = unreflectedMoves({ moves, rosters: rostersOf(financial), idByNbaId, today });
  const factsDue = playersFactsCanComplete(financial, args.nbaFacts ?? {}, {
    historyFilePlayers: new Set(args.contractHistoryFile.players.map((player) => player.playerId)),
    nbaIdOf: new Map(
      args.yearsOfServiceFile.players.filter((record) => record.nbaId).map((record) => [record.playerId, Number(record.nbaId)] as const)
    ),
  });
  const picks = await refreshDraftRights({
    draftBytes,
    asOf,
    moves: newMovesSince(rows, picksCheckedThrough(draftBytes)).filter((move) => move.includesPicks),
    fetchTrades: () => args.fetchPage(`${SALARY_SITE}/trades`),
    slugs: SALARY_TEAM_SLUGS,
  });
  const pickMoves = picks.pending;
  const onlyIfChanged = !pending.length && !factsDue.length && !picks.changed && !args.rebuild;
  const firstDay = args.gameDays?.firstGameDays?.[String(financial.seasonId)] ?? since;
  const seasonMoves = newMovesSince(rows, firstDay).filter((move) => move.nbaPlayerId && move.kind !== 'other');
  const recheck = teamsTouchedBy(seasonMoves);
  const tenDays = new Map<string, NewMove>();
  for (const move of seasonMoves) {
    const playerId = idByNbaId.get(move.nbaPlayerId);
    if (!playerId || move.kind !== 'signed' || move.contract !== '10-day') continue;
    if (!seasonMoves.some((other) => other !== move && other.nbaPlayerId === move.nbaPlayerId && other.date >= move.date))
      tenDays.set(playerId, move);
  }
  if (onlyIfChanged && !recheck.length) return null;
  const feedSha = createHash('sha256').update(args.feedText).digest('hex');
  const result = await refreshTeams({
    financial,
    priorObservations: args.june5Observations,
    nbaFacts: args.nbaFacts,
    signingMoves: newMovesSince(rows, '2026-07-01'),
    teams: teamsTouchedBy(pending.map((problem) => problem.move)),
    recheck,
    tenDays,
    onlyIfChanged,
    asOf,
    fetchPage: args.fetchPage,
    unchangedEvidence: `NBA player-movement feed sha256:${feedSha}: no player move for this team from ${since} through ${today} is missing from its roster (moves naming only picks, and ended 10-day contracts, are not roster moves)`,
  });
  if (!result) return null;
  const yearsOfService = await yearsOfServiceForNewPlayers({
    financial: result.financial,
    known: new Set(args.yearsOfServiceFile.players.map((record) => record.playerId)),
    knownNbaIds: args.nbaIdsCache,
    throughSeason: args.yearsOfServiceFile.throughSeason,
    gameDays: args.gameDays,
    throughDate: today,
    rows,
    stats,
  });
  for (const record of yearsOfService) if (record.nbaId) idByNbaId.set(record.nbaId, record.playerId);
  const contractHistory = await refreshContractHistory({
    history: args.contractHistoryFile,
    financial: result.financial,
    rows,
    throughDate: today,
    nbaIds: new Map<string, number | null>([
      ...args.yearsOfServiceFile.players.map((record) => [record.playerId, record.nbaId ?? null] as const),
      ...yearsOfService.map((record) => [record.playerId, record.nbaId] as const),
    ]),
    stats,
  });
  // Every move in the window must now show on the rebuilt rosters.
  const missing = unreflectedMoves({ moves, rosters: rostersOf(result.financial), idByNbaId, today });
  if (missing.length)
    throw new Error(
      `The salary site does not show these NBA moves yet; nothing is published: ${missing
        .map(
          (problem) =>
            `${problem.move.date} ${problem.move.description}${
              problem.reason === 'not-identified'
                ? ' (player not identified; add his NBA ID to player-scrape/shared/nba_ids_cache.json)'
                : ''
            }`
        )
        .join('; ')}`
    );
  const verifiedYears = new Map<string, number | null>();
  for (const team of Object.values(financial.teams as Record<string, Doc>))
    for (const contract of (team.activeContracts as Doc[]) ?? [])
      if (contract.player_id && 'yearsOfService' in contract)
        verifiedYears.set(String(contract.player_id), Number.isInteger(contract.yearsOfService) ? Number(contract.yearsOfService) : null);
  // Waived players who left a rebuilt team join the Sandbox free-agent pool.
  // Properly cased names: the years-of-service file's, else the roster's in title case.
  const titleCase = (name: string) => name.toLowerCase().replace(/\b([a-z])/g, (letter) => letter.toUpperCase());
  const beforeNames = new Map<string, string>(
    Object.values(rostersOf(financial)).flat().map((player) => [player.playerId, titleCase(player.name)] as const)
  );
  for (const record of args.yearsOfServiceFile.players as { playerId: string; displayName?: string }[])
    if (record.displayName)
      beforeNames.set(record.playerId, record.displayName === record.displayName.toUpperCase() ? titleCase(record.displayName) : record.displayName);
  // Candidates: players who left a rebuilt team now, and anyone waived in the
  // window (a waiver the NBA posted after the refresh that dropped him).
  const waivedInWindow = moves
    .filter((move) => move.kind === 'waived' && idByNbaId.has(move.nbaPlayerId) && move.team)
    .map((move) => ({ playerId: idByNbaId.get(move.nbaPlayerId) as string, team: move.team as string }));
  const june5Profiles = new Map(args.june5Observations.map((observation) => [observation.playerId, observation] as const));
  for (const observation of args.june5Observations)
    if (!beforeNames.has(observation.playerId))
      beforeNames.set(observation.playerId, String((JSON.parse(observation.artifactContent) as Doc).displayName ?? observation.playerId));
  const candidates = waivedFreeAgents({
    left: [
      ...result.reports.flatMap((report) => report.left.map((playerId) => ({ playerId, team: report.teamCode }))),
      ...waivedInWindow,
    ],
    rosters: rostersOf(result.financial),
    moves,
    nbaIdOf: new Map([...idByNbaId].map(([nbaId, playerId]) => [playerId, nbaId] as const)),
    names: beforeNames,
  });
  // A bio is needed: his last page dropped now, or his June 5 record.
  const pool = {
    added: candidates.added.filter((player) => result.droppedProfiles[player.playerId] || june5Profiles.has(player.playerId)),
    notAdded: [
      ...candidates.notAdded,
      ...candidates.added
        .filter((player) => !result.droppedProfiles[player.playerId] && !june5Profiles.has(player.playerId))
        .map((player) => `${player.playerId} (no profile)`),
    ],
  };
  return {
    financial: result.financial,
    draftBytes: redateDraftPackage(draftBytes, asOf, pickMoves, picks.draft),
    yearsOfService,
    contractHistory,
    freeAgentsAdded: pool.added.map((player) => ({
      ...player,
      profile: result.droppedProfiles[player.playerId] ?? null,
      // His verified years of service, from the package he was rostered in.
      ...(verifiedYears.has(player.playerId) ? { yearsOfService: verifiedYears.get(player.playerId) ?? null } : {}),
    })),
    summary: {
      freeAgentsAdded: pool.added.map((player) => player.playerId),
      leftButNotAdded: pool.notAdded,
      window: { since, through: today },
      movesInWindow: moves.length,
      movesApplied: pending.length,
      // Players the committed NBA facts now complete (an earlier stats outage).
      factsApplied: factsDue,
      teams: result.reports,
      // Players now on no roster: their contract records left the release.
      contractsDropped: result.contractsDropped,
      newPlayersYearsOfService: yearsOfService,
      picksNeedingDetails: pickMoves,
      // Players without committed NBA facts when stats.nba.com did not answer:
      // add them to nba-new-player-facts.json from a machine it answers.
      nbaStatsUnreachable: stats.down,
      nbaFacts: stats.facts,
    },
  };
}
