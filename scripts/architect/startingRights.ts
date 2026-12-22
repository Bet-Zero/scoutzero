/**
 * Rights history for each current-Season cap hold in the starting data, so a
 * hold's Free Agent Amount and Bird rights are governed (projectRightsStateAsOf)
 * instead of "needs input".
 *
 * Collected facts only:
 *   - service Seasons: the player's NBA teams in each of the last three
 *     Seasons and his transactions (nba-hold-rights-<date>.json). Rights stay
 *     with a player through trades. A waiver claim starts the new team’s
 *     service. Signing after clearing waivers also starts over (CBA2-C14).
 *   - prior contract and last salary: the June 5 contract release, the end of
 *     last Season, with reviewed contract expiries after June 5;
 *   - minimum and maximum salaries: the official 2026-27 minimum scale and the
 *     published Salary Cap.
 *
 * Owner decisions (2026-12-07): a signing bonus or earned performance bonus
 * the salary source does not list is taken as $0 and labelled as an
 * assumption; the Estimated Average Player Salary is not published, so it is
 * left out and a hold that depends on it stays "needs input".
 *
 * A player is left without rights history (his hold stays "needs input") when
 * his last contract does not end with last Season, was a Two-Way contract, he
 * is a Restricted Free Agent (CBA2-C01.7 is not built), or his years of
 * service are unknown.
 *
 * Rights ledgers name their World. The starting data uses STARTING_WORLD_ID;
 * World and Sandbox creation replace it with the real World ID.
 */
import {
  RIGHTS_EVENT_LEDGER_PAYLOAD_VERSION,
  createRightsEventLedger,
  type FreeAgentAmountKind,
  type RightsEventLedgerPayload,
  type RightsServiceSeason,
  type RightsSourceReference,
} from '../../src/features/architect/utils/rightsHistory';
import { MINIMUM_SALARY_SCALES } from '../../src/features/architect/data/minimumSalaryScales';

import { STARTING_WORLD_ID } from '../../functions/src/architect/startingWorldDocuments';

export { STARTING_WORLD_ID };

type JsonObject = Record<string, unknown>;

export type HoldRightsPlayer = {
  playerId: string;
  holdTeam: string;
  nbaId: number | null;
  regularSeasonCount?: number | null;
  /** Latest reported outcome of the same contract, after the June 5 projection. */
  reviewedExpiry?: {
    source: string;
    checkedAt: string;
    signingDate: string;
    finalSeason: string;
    finalSalary: number;
    status: 'UFA' | 'UFA (No QO)' | 'UFA (Decl. Opt.)';
    teamOptionDeclineReportedOn?: string;
  };
  teamSeasons: Record<string, string[]> | null;
  transactions: { date: string; kind: string; team: string | null; fromTeam?: string | null }[] | null;
};

export type HoldRightsFile = {
  throughDate: string;
  throughSeason: string;
  players: HoldRightsPlayer[];
};

export type StartingRightsResult = {
  ledgers: Record<string, RightsEventLedgerPayload>;
  established: { team: string; playerId: string; birdType: string }[];
  skipped: { team: string; playerId: string; reason: string }[];
};

/** The June 5 contract release, by its public history's neutral ID (no source names in the public start). */
const JUNE5_ARTIFACT = 'scoutzero-contract-history-2026-06-05-v1';

const CANON_LEAVES = [
  'CBA2-C01.2',
  'CBA2-C01.3',
  'CBA2-C01.4',
  'CBA2-C01.5',
  'CBA2-C01.6',
  'CBA2-C14.1',
  'CBA2-C14.2',
  'CBA2-C14.3',
  'CBA2-C14.4',
];

const seasonOf = (startYear: number) =>
  `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
const endYear = (season: string) => Number(season.slice(0, 4)) + 1;

/** Maximum salary as a share of the Salary Cap by years of service (CBA2-A04). */
function maximumSalary(cap: number, yearsOfService: number): number {
  const share = yearsOfService >= 10 ? 0.35 : yearsOfService >= 7 ? 0.3 : 0.25;
  return Math.round(cap * share);
}

/**
 * Service Seasons for the three Seasons before `salaryCapYear`, latest
 * first. The chain starts at the hold team and follows trades and waiver
 * claims back; a Season with no games, or a signing from another team,
 * ends it (earlier Seasons are not credited).
 */
export function serviceSeasons(
  player: HoldRightsPlayer,
  salaryCapYear: number,
  source: (id: string) => RightsSourceReference
): RightsServiceSeason[] {
  const transactions = [...(player.transactions ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  // A fresh signing after clearing waivers restarts continuity even with
  // the same team. A claim keeps the existing first-season route (C14.2–3).
  const lastWaiver = transactions.filter((row) => row.kind === 'waived').at(-1);
  const returnAfterWaiver = lastWaiver && transactions
    .slice(transactions.indexOf(lastWaiver) + 1)
    .find((row) => ['claimed', 'signed', 're-signed'].includes(row.kind));
  const rows: RightsServiceSeason[] = [];
  let chainTeam: string | null = player.holdTeam;
  let route: RightsServiceSeason['continuityRoute'] = 'same-team';
  let continuityEventId: string | null = null;
  for (let offset = 1; offset <= 3; offset += 1) {
    const year = salaryCapYear - offset;
    const season = seasonOf(year - 1);
    const teams = player.teamSeasons?.[season] ?? [];
    const lastTeam = teams.at(-1) ?? null;
    const credited = chainTeam !== null && lastTeam === chainTeam &&
      (!returnAfterWaiver || returnAfterWaiver.date <= `${year}-06-30`);
    rows.push({
      serviceRecordId: `service:${player.playerId}:${year}`,
      serviceRecordVersion: 1,
      salaryCapYear: year,
      serviceStatus: credited ? 'credited' : 'not-credited',
      creditedTeamId: credited ? chainTeam : null,
      rightsTeamId: player.holdTeam,
      continuityRoute: credited ? route : 'not-applicable',
      continuityEventId: credited ? continuityEventId : null,
      source: source(`nba-teams:${player.playerId}:${season}`),
      recordStatus: 'current',
      supersedesServiceRecordVersion: null,
    });
    if (!credited) {
      chainTeam = null;
      continue;
    }
    // How he joined the chain team during this Season, if he did.
    const from = `${year - 1}-07-01`;
    const through = `${year}-06-30`;
    const arrival = transactions
      .filter(
        (transaction) =>
          transaction.team === chainTeam &&
          transaction.date >= from &&
          transaction.date <= through &&
          ['traded', 'claimed', 'signed'].includes(transaction.kind)
      )
      .at(-1);
    if (!arrival) continue;
    if (arrival.kind === 'traded' && arrival.fromTeam) {
      continuityEventId = `nba-transaction:${player.playerId}:${arrival.date}:traded:${arrival.fromTeam}:${arrival.team}`;
      route = 'trade-assignment';
      chainTeam = arrival.fromTeam;
      // Follow back trades that brought him to each earlier team in the same
      // Season before it (e.g. traded twice in one offseason).
      let before = arrival.date;
      for (;;) {
        const earlier = transactions
          .filter(
            (transaction) =>
              transaction.kind === 'traded' &&
              transaction.team === chainTeam &&
              transaction.date >= from &&
              transaction.date < before
          )
          .at(-1);
        if (!earlier?.fromTeam) break;
        chainTeam = earlier.fromTeam;
        before = earlier.date;
      }
    } else if (arrival.kind === 'claimed') {
      continuityEventId = `nba-transaction:${player.playerId}:${arrival.date}:claimed:${arrival.team}`;
      route = 'first-season-waiver-claim';
      chainTeam = null; // the claiming team's own Seasons only
    } else {
      // A signing keeps the chain only when he was last with the same team.
      const earlierSeason = seasonOf(year - 2);
      const previousTeam = (player.teamSeasons?.[earlierSeason] ?? []).at(-1) ?? null;
      if (previousTeam !== chainTeam) chainTeam = null;
    }
  }
  return rows;
}

/**
 * June's projected RFA or second season can be superseded only by a
 * confirmed unrestricted expiry of that exact minimum contract. A generic
 * hold (or its price) alone says nothing about an outstanding QO.
 */
function matchesReviewedExpiry(
  player: HoldRightsPlayer,
  record: JsonObject,
  terms: JsonObject,
  lastSeason: string,
  seasonId: string
): boolean {
  const expiry = player.reviewedExpiry;
  const salaries = (terms.salaries ?? []) as JsonObject[];
  const signing = terms.signingDate as JsonObject;
  const agency = terms.freeAgency as JsonObject;
  const prior = salaries[0];
  const option = salaries[1];
  const year = endYear(lastSeason);
  const latest = [...(player.transactions ?? [])].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  if (
    !expiry || expiry.finalSeason !== lastSeason ||
    expiry.source !== `https://www.salaryswish.com/players/${player.playerId.replaceAll('_', '-')}` ||
    !/^\d{4}-\d{2}-\d{2}$/.test(expiry.checkedAt) || expiry.checkedAt < `${year}-07-01` ||
    record.teamId !== player.holdTeam || terms.signingTeam !== player.holdTeam ||
    player.teamSeasons?.[lastSeason]?.at(-1) !== player.holdTeam ||
    latest?.team !== player.holdTeam || latest.date !== expiry.signingDate ||
    player.transactions?.filter((row) => row.date === latest.date).length !== 1 ||
    !['signed', 're-signed', 'converted-to-standard'].includes(latest.kind) ||
    signing?.precision !== 'date' || signing.value !== expiry.signingDate ||
    terms.isRookieScale !== false || terms.isExtension !== false ||
    !['VETERAN CONTRACT', 'ROOKIE CONTRACT'].includes(String(terms.contractType)) ||
    terms.signedUsing !== 'Minimum Salary Exception' ||
    terms.contractLength !== salaries.length || terms.startSeason !== lastSeason ||
    prior?.season !== lastSeason || prior.option != null || prior.salary !== expiry.finalSalary
  ) return false;

  if (expiry.status === 'UFA (Decl. Opt.)') {
    const declined = expiry.teamOptionDeclineReportedOn;
    const recorded = (option?.optionDecisionDate as JsonObject | undefined)?.value;
    // The team declined its only additional season. Only the first season
    // took effect. The report date does not establish an exercise time.
    // An exercised, protected or conflicting year never qualifies.
    return salaries.length === 2 && terms.endSeason === seasonId &&
      agency?.year === year + 1 && ['UFA', 'RFA'].includes(String(agency.type)) &&
      agency.hasOption === true && agency.optionYear === seasonId && agency.optionType === 'TO' &&
      option?.season === seasonId && option.option === 'TO' && option.optionHolder === 'team' &&
      option.guaranteed === false && option.guaranteedAmount === 0 &&
      (option.optionUsed === null || option.optionUsed === false) &&
      typeof declined === 'string' && declined.startsWith(String(year)) &&
      /^\d{4}-06-(?:0[1-9]|[12]\d|30)$/.test(declined) &&
      (recorded == null || recorded === declined);
  }
  return (expiry.status === 'UFA' || expiry.status === 'UFA (No QO)') &&
    expiry.teamOptionDeclineReportedOn === undefined && salaries.length === 1 &&
    terms.endSeason === lastSeason && agency?.type === 'RFA' &&
    agency.year === year && agency.hasOption === false;
}

export function buildStartingRights(args: {
  financial: JsonObject;
  holdRights: HoldRightsFile;
  june5Release: unknown;
  yearsOfService: ReadonlyMap<string, number | null>;
  salaryCap: number;
}): StartingRightsResult {
  const seasonId = String(args.financial.seasonId);
  const asOf = String(args.financial.asOf ?? '').slice(0, 10);
  const salaryCapYear = endYear(seasonId);
  const lastSeason = seasonOf(salaryCapYear - 2);
  const scale = MINIMUM_SALARY_SCALES[seasonId as keyof typeof MINIMUM_SALARY_SCALES];
  if (!scale) throw new Error(`No minimum salary scale for ${seasonId}.`);
  const window = { effectiveFrom: `${salaryCapYear - 1}-07-01`, effectiveThrough: `${salaryCapYear}-06-30` };
  const source = (
    sourceId: string,
    artifact: string,
    field: string,
    authority: 'official' | 'projected' = 'official'
  ): RightsSourceReference => ({
    sourceId,
    sourceVersion: 1,
    authority,
    artifact,
    field,
    ...window,
    recordStatus: 'current',
    supersedesSourceVersion: null,
  });
  const nbaSource = (id: string) =>
    source(id, `scripts/architect/data/nba-hold-rights-${args.holdRights.throughDate}.json`, 'teamSeasons');

  const records = (args.june5Release as { records?: JsonObject[] }).records ?? [];
  const byPlayer = new Map(records.map((record) => [String(record.playerId), record]));
  const facts = new Map(args.holdRights.players.map((player) => [`${player.holdTeam}:${player.playerId}`, player]));
  const teams = args.financial.teams as Record<string, JsonObject>;
  // A new signing, a second team with a hold, or competing histories
  // would make an earlier expiry unsafe to apply.
  const active = new Set<string>();
  const currentHolds: JsonObject[] = [];
  for (const data of Object.values(teams)) {
    for (const key of ['players', 'roster', 'activeContracts']) {
      for (const row of (data[key] as (string | JsonObject)[] | undefined) ?? []) {
        active.add(typeof row === 'string' ? row : String(row.player_id ?? row.playerId ?? row.id));
      }
    }
    for (const hold of (data.capHolds as JsonObject[] | undefined) ?? []) {
      if (hold.season === seasonId) currentHolds.push(hold);
    }
  }
  const result: StartingRightsResult = { ledgers: {}, established: [], skipped: [] };

  for (const [team, data] of Object.entries(teams)) {
    const holds = ((data.capHolds as JsonObject[] | undefined) ?? []).filter((hold) => hold.season === seasonId);
    const events = [];
    for (const hold of holds) {
      const playerId = String(hold.playerId);
      const skip = (reason: string) => result.skipped.push({ team, playerId, reason });
      const player = facts.get(`${team}:${playerId}`);
      const record = byPlayer.get(playerId);
      const terms = (record?.resultingState as JsonObject | undefined)?.terms as JsonObject | undefined;
      if (!player?.teamSeasons || !record || !terms) {
        skip('no collected facts');
        continue;
      }
      const salaries = (terms.salaries as JsonObject[]) ?? [];
      const reviewed = player.reviewedExpiry;
      if (reviewed && (
        asOf < reviewed.checkedAt || active.has(playerId) ||
        hold.active === false || hold.isSigned !== false || hold.type !== 'FA Cap Hold' ||
        currentHolds.filter((row) => row.playerId === playerId).length !== 1 ||
        records.filter((row) => row.playerId === playerId).length !== 1 ||
        args.holdRights.players.filter((row) => row.playerId === playerId).length !== 1 ||
        !matchesReviewedExpiry(player, record, terms, lastSeason, seasonId)
      )) {
        skip('reviewed expiry conflicts with the contract, transactions or current team books');
        continue;
      }
      const last = reviewed ? salaries[0] : salaries.at(-1);
      if (last?.season !== lastSeason) {
        skip(`last contract ends ${String(last?.season)}, not ${lastSeason}`);
        continue;
      }
      if (/two-way/i.test(String(terms.contractType))) {
        skip('last contract was a Two-Way contract');
        continue;
      }
      const knownYears = args.yearsOfService.get(playerId);
      const yearsOfService =
        knownYears ?? ((player.regularSeasonCount ?? 0) >= 10 ? 10 : null);
      if (yearsOfService === null || yearsOfService === undefined) {
        skip('years of service unknown');
        continue;
      }
      const freeAgency = (terms.freeAgency ?? {}) as JsonObject;
      if (!reviewed && freeAgency.type === 'RFA') {
        // A Restricted Free Agent's amount is the greatest of his Free Agent
        // Amount and outstanding Qualifying Offers (CBA2-C01.7), which the
        // rights history does not carry yet.
        skip('restricted free agent: amount needs Qualifying Offer authority (CBA2-C01.7)');
        continue;
      }
      const freeAgentStatus = 'UFA' as const;
      const minimum = scale[Math.min(yearsOfService, 10)];
      if (reviewed && hold.amount !== Math.min(minimum, scale[2])) {
        skip('minimum free agent amount disagrees with the current hold');
        continue;
      }
      const amounts: [FreeAgentAmountKind, number, RightsSourceReference][] = [
        ['prior-regular-salary', Number(last.salary ?? 0), source(`june5:${playerId}:salary`, JUNE5_ARTIFACT, `${lastSeason} salary`)],
        // Owner decision 2026-12-07: not listed by the salary source, taken as $0.
        ['prior-signing-bonus-allocation', 0, source(`assumed-zero:${playerId}:signing-bonus`, 'owner-decision-2026-12-07', 'assumed $0: no signing bonus listed by the salary source', 'projected')],
        ['earned-performance-bonuses', 0, source(`assumed-zero:${playerId}:performance-bonuses`, 'owner-decision-2026-12-07', 'assumed $0: no earned bonus listed by the salary source', 'projected')],
        ['applicable-minimum-salary', minimum, source(`minimum-scale:${seasonId}:${Math.min(yearsOfService, 10)}`, 'src/features/architect/data/minimumSalaryScales.ts', `${seasonId} minimum, ${yearsOfService} years of service`)],
        ['two-years-service-minimum-salary', scale[2], source(`minimum-scale:${seasonId}:2`, 'src/features/architect/data/minimumSalaryScales.ts', `${seasonId} minimum, 2 years of service`)],
        ['applicable-maximum-salary', maximumSalary(args.salaryCap, yearsOfService), source(`maximum-salary:${seasonId}:${yearsOfService}`, 'scripts/architect/data/league-season-2026-27.json', 'Salary Cap share by years of service')],
      ];
      const seasons = serviceSeasons(player, salaryCapYear, nbaSource);
      events.push({
        eventId: `rights-established:${playerId}:${salaryCapYear}`,
        eventVersion: 1,
        eventKind: 'rights-established' as const,
        worldId: STARTING_WORLD_ID,
        playerId,
        teamId: team,
        salaryCapYear,
        executedAt: window.effectiveFrom,
        effectiveAt: window.effectiveFrom,
        recordedAt: `${reviewed?.checkedAt ?? window.effectiveFrom}T04:00:00Z`,
        predecessorEventId: null,
        predecessorState: null,
        resultingState: { stateId: `rights:${team}:${playerId}`, stateVersion: 1 },
        provenance: {
          sourceTransactionId: `starting-data:nba-hold-rights-${args.holdRights.throughDate}`,
          authoringIdentity: null,
        },
        recordStatus: 'current' as const,
        supersedesEventVersion: null,
        canonLeafIds: CANON_LEAVES,
        freeAgentStatus,
        rightOfFirstRefusal: 'not-applicable' as const,
        serviceHistoryCompleteFromSalaryCapYear: salaryCapYear - 3,
        serviceSeasons: seasons,
        priorContract: {
          contractId: String(record.contractId),
          contractVersion: Number(record.contractVersion ?? 1),
          finalSalaryCapYear: salaryCapYear - 1,
          wasOneSeasonMinimumContract:
            !!reviewed || (Number(terms.contractLength) === 1 && /minimum/i.test(String(terms.signedUsing ?? ''))),
          wasRookieScaleFourthYear: terms.isRookieScale === true && Number(terms.contractLength) === 4,
          source: reviewed
            ? source(`expiry:${playerId}:${reviewed.checkedAt}`,
                `scripts/architect/data/nba-hold-rights-${args.holdRights.throughDate}.json`, 'reviewedExpiry')
            : source(`june5:${playerId}:contract`, JUNE5_ARTIFACT, 'contract'),
        },
        amountRecords: amounts.map(([kind, amount, amountSource]) => ({
          amountRecordId: `amount:${playerId}:${kind}:${salaryCapYear}`,
          amountRecordVersion: 1,
          kind,
          salaryCapYear,
          amount,
          source: amountSource,
          recordStatus: 'current' as const,
          supersedesAmountRecordVersion: null,
        })),
      });
      const credited = seasons.map((row) => row.serviceStatus === 'credited');
      result.established.push({
        team,
        playerId,
        birdType: credited.every(Boolean) ? 'Full Bird' : credited[0] && credited[1] ? 'Early Bird' : 'Non-Bird',
      });
    }
    if (events.length === 0) continue;
    result.ledgers[team] = createRightsEventLedger({
      payloadVersion: RIGHTS_EVENT_LEDGER_PAYLOAD_VERSION,
      ledgerId: `rights:${team}`,
      ledgerVersion: events.length,
      worldId: STARTING_WORLD_ID,
      teamId: team,
      events,
    });
  }
  return result;
}

/** The financial package with each team's starting rights ledger set. */
export function withStartingRights(
  financial: JsonObject,
  args: Omit<Parameters<typeof buildStartingRights>[0], 'financial'>
): JsonObject {
  const { ledgers } = buildStartingRights({ financial, ...args });
  const teams = financial.teams as Record<string, JsonObject>;
  return {
    ...financial,
    teams: Object.fromEntries(
      Object.entries(teams).map(([code, team]) => {
        const { rightsLedger: _previous, ...rest } = team;
        void _previous;
        return [code, ledgers[code] ? { ...rest, rightsLedger: ledgers[code] } : rest];
      })
    ),
  };
}
