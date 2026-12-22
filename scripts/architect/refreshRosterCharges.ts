/** Reconcile source rows before the normal salary-book and release checks.
 * Never infer a signing team from the last team to carry dead salary. */
import { getScaleForSeason } from '@/features/architect/data/minimumSalaryScales';
import {
  minimumSigningSeasonDays,
  prorateSigningMinimum,
} from '@/features/architect/utils/signings/minimumSigningProration';
import type { parseTenDayHistory } from '../../player-scrape/contracts/scripts/parse_player';
import type { parseTeamHtml } from '../../team-scrape/team-data/scripts/parse_team';
import type { NewMove } from './nbaNewMoves';

type Page = Awaited<ReturnType<typeof parseTeamHtml>>;
type Row = Page['roster'][number];
export type RosterCheck = {
  date: string;
  team: string;
  reportedTeam: string;
  evidence: string;
};
export type CheckedSigning = RosterCheck & { playerId: string; years: number };

// Only an independently checked roster disagreement, still supported by the
// latest NBA movement, can reassign a dated rest-of-season minimum.
export function activeSigningChecks(
  facts: Record<
    string,
    { nbaId?: number; regularSeasons?: string[]; rosterCheck?: RosterCheck }
  >,
  moves: NewMove[],
  teams: Set<string>
) {
  const checks: CheckedSigning[] = [];
  for (const [playerId, fact] of Object.entries(facts)) {
    const check = fact.rosterCheck;
    if (!check || !(teams.has(check.team) || teams.has(check.reportedTeam)))
      continue;
    const relevant = moves.filter(
      (m) =>
        m.nbaPlayerId === fact.nbaId &&
        m.kind !== 'other' &&
        m.date >= check.date
    );
    if (relevant.some((m) => m.date > check.date)) continue;
    const [signing] = relevant;
    if (
      !fact.nbaId ||
      !check.evidence ||
      !fact.regularSeasons ||
      relevant.length !== 1 ||
      signing.kind !== 'signed' ||
      signing.contract !== 'rest-of-season' ||
      signing.team !== check.team ||
      !signing.description
        .toLowerCase()
        .includes(' ' + playerId.replaceAll('_', ' ') + ' ')
    )
      throw new Error(
        'NBA signing does not corroborate roster check for ' + playerId
      );
    teams.add(check.reportedTeam);
    teams.add(check.team);
    checks.push({ ...check, playerId, years: fact.regularSeasons.length });
  }
  return checks;
}

function adjust(page: Page, cap: number, guaranteed: number) {
  const totals = page.totals;
  for (const field of [
    'totalSalary',
    'capHit',
    'activeSalary',
    'guaranteedSalary',
    'capSpace',
    'firstApronRoom',
    'secondApronRoom',
  ] as const) {
    const old = totals[field];
    if (!Number.isSafeInteger(old))
      throw new Error('Missing team amount: ' + field);
    totals[field] =
      old! +
      (field === 'guaranteedSalary'
        ? guaranteed
        : ['capSpace', 'firstApronRoom', 'secondApronRoom'].includes(field)
          ? -cap
          : cap);
  }
  for (const line of [
    'luxuryTaxLine',
    'firstApronLine',
    'secondApronLine',
  ] as const) {
    const limit = totals[line];
    const crossed = totals.capHit! >= limit! !== totals.capHit! - cap >= limit!;
    if (!limit || crossed)
      throw new Error('Roster correction needs review at ' + line);
  }
  if (typeof totals.taxSpace === 'number') totals.taxSpace -= cap;
}

function verifyPage(page: Page, excludeTwoWays = false) {
  const { totals: t, roster } = page;
  const hits = roster.reduce(
    (sum, r) =>
      sum +
      (excludeTwoWays && r.charge?.twoWay ? 0 : (r.charge?.capHit ?? NaN)),
    0
  );
  if (
    hits !== t.activeSalary ||
    hits + t.deadCapTotal! !== t.capHit ||
    t.capHit! + t.capHoldsTotal! + (t.incompleteRosterCharges ?? 0) !==
      t.totalSalary
  )
    throw new Error(
      page.teamCode + ': cannot reconcile the source roster charges'
    );
}

export function reconcileRosterCharges(
  pages: Map<string, Page>,
  checks: CheckedSigning[]
) {
  const rerouted = new Map<string, CheckedSigning>();
  for (const check of checks) {
    const from = pages.get(check.reportedTeam)!;
    const to = pages.get(check.team)!;
    const match = (row: Row) =>
      row.sourceUrl?.endsWith(
        '/players/' + check.playerId.replaceAll('_', '-')
      );
    const held = from.roster.filter(match);
    const received = to.roster.filter(match);
    if (held.length + received.length !== 1)
      throw new Error('Ambiguous roster for ' + check.playerId);
    verifyPage(from);
    verifyPage(to);
    const row = held[0] ?? received[0];
    const charge = row.charge;
    const days = minimumSigningSeasonDays(check.date, 2027);
    const scale = getScaleForSeason('2026-27')!;
    // CBA2-C05.1–2 and C13.23. Never extrapolate other deal types.
    if (
      from.season !== '2026-27' ||
      to.season !== from.season ||
      !days?.inRegularSeason ||
      check.years < 3 ||
      !charge ||
      charge.twoWay ||
      charge.salary !==
        prorateSigningMinimum(scale[Math.min(10, check.years)], days) ||
      charge.guaranteed !== charge.salary ||
      charge.capHit !== prorateSigningMinimum(scale[2], days)
    )
      throw new Error('Unverified prorated minimum for ' + check.playerId);
    rerouted.set(row.sourceUrl!, check);
    if (received.length) continue;
    from.roster = from.roster.filter((r) => r !== row);
    to.roster.push(row);
    const future = from.capHolds.filter(
      (h) => h.sourceUrl === row.sourceUrl && h.season && h.season > from.season
    );
    from.capHolds = from.capHolds.filter((h) => !future.includes(h));
    to.capHolds.push(...future);
    adjust(from, -charge.capHit, -charge.salary);
    adjust(to, charge.capHit, charge.salary);
  }
  for (const page of pages.values()) {
    const twoWays = page.roster.filter((r) => r.charge?.twoWay);
    if (twoWays.length > 3)
      throw new Error(page.teamCode + ': more than three Two-Way players');
    if (page.roster.some((r) => !r.charge))
      throw new Error('Missing roster classification for ' + page.teamCode);
    const total = twoWays.reduce(
      (sum, r) => sum + (r.charge?.capHit ?? NaN),
      0
    );
    if (total !== 0) {
      verifyPage(page);
      for (const { charge } of twoWays)
        if (
          charge!.capHit !== 0 &&
          (charge!.capHit !== charge!.salary ||
            !Number.isSafeInteger(charge!.capHit) ||
            charge!.capHit! < 0)
        )
          throw new Error('Unconfirmed Two-Way charge on ' + page.teamCode);
      adjust(page, -total, 0);
    }
    page.totals.twoWayCount = twoWays.length;
    page.totals.rosterCount = page.roster.length - twoWays.length;
    verifyPage(page, true);
  }
  return rerouted;
}

export function reconcilePlayerCharge(
  row: Row,
  doc: Record<string, any>,
  season: string,
  check?: CheckedSigning
) {
  const c = doc.contract;
  const salary = c?.salariesByYear?.find(
    (s: { season: string }) => s.season === season
  );
  const charge = row.charge;
  if (!charge || !salary || charge.twoWay !== (c.contractType === 'TWO-WAY'))
    throw new Error('Inconsistent roster classification for ' + doc.playerId);
  if (charge.twoWay) {
    if (
      salary.capHit !== charge.capHit ||
      salary.salary !== charge.salary ||
      (charge.capHit !== 0 && !/^two[- ]way$/i.test(c.signedUsing))
    )
      throw new Error('Unconfirmed Two-Way terms for ' + doc.playerId);
    // CBA2-C20.3: compensation remains payable but is excluded from Team Salary.
    if (salary.capHit !== 0)
      doc.source = {
        ...doc.source,
        rosterReconciliation: {
          reportedCapHit: salary.capHit,
          authority: 'CBA2-C20.3',
        },
      };
    salary.capHit = 0;
  }
  if (check) {
    if (
      doc.playerId !== check.playerId ||
      doc.teamCode !== check.team ||
      ![check.reportedTeam, check.team].includes(c.signingTeam) ||
      Date.parse(c.signingDate) !== Date.parse(check.date) ||
      c.signedUsing !== 'Minimum Salary Exception' ||
      c.salariesByYear.length !== 1 ||
      doc.futureContract ||
      salary.capHit !== charge.capHit ||
      salary.salary !== charge.salary ||
      salary.guaranteedAmount !== charge.guaranteed
    )
      throw new Error('Inconsistent signing record for ' + doc.playerId);
    if (c.signingTeam === check.team) return;
    doc.source = {
      ...doc.source,
      rosterReconciliation: {
        reportedSigningTeam: c.signingTeam,
        reportedExecutive: c.signingExecutive,
        evidence: check.evidence,
        signingDate: check.date,
        confirmedTeam: check.team,
      },
    };
    c.signingTeam = check.team;
    c.signedByCurrentTeam = true;
    delete c.signingExecutive;
  }
}

type RetainedPlayer = {
  source?: { playerPageUrl?: string };
  contract?: {
    signingDate?: string;
    contractType?: string;
    salariesByYear?: {
      season: string;
      salary: number;
      capHit: number;
      guaranteedAmount?: number;
    }[];
  };
};

/**
 * Check late corrections against the last actual source observation.
 * Book amounts can include reviewed corrections absent from the source.
 * Roster changes must still be backed by the NBA movement feed.
 */
export function changedTeamCharges(
  page: Page,
  team: Record<string, unknown>,
  latest: ReadonlyMap<string, RetainedPlayer>,
  tenDays: ReadonlyMap<string, NewMove> = new Map()
): boolean {
  const byUrl = new Map<string, { id: string; doc: RetainedPlayer }>();
  for (const { id } of team.players as { id: string }[]) {
    const doc = latest.get(id);
    const url = doc?.source?.playerPageUrl;
    if (!doc || !url || byUrl.has(url))
      throw new Error(page.teamCode + ': ambiguous retained player page');
    byUrl.set(url, { id, doc });
  }
  const priorTotals = team.totals as { guaranteedSalary: number };
  const guaranteesChanged =
    page.totals.guaranteedSalary !== priorTotals.guaranteedSalary;
  let changed = false;
  for (const { sourceUrl, charge } of page.roster) {
    const contract = sourceUrl && byUrl.get(sourceUrl)?.doc.contract;
    const prior =
      contract &&
      contract.salariesByYear?.find((s) => s.season === page.season);
    if (!sourceUrl || !contract || !prior || !charge)
      throw new Error(
        page.teamCode + ': unmatched roster charge on ' + sourceUrl
      );
    byUrl.delete(sourceUrl);
    if (
      prior.salary !== charge.salary ||
      prior.capHit !== (charge.twoWay ? 0 : charge.capHit) ||
      (contract.contractType === 'TWO-WAY') !== charge.twoWay ||
      ((guaranteesChanged || charge.twoWay) &&
        prior.guaranteedAmount !== charge.guaranteed)
    )
      changed = true;
  }

  // A Ten-Day can end without a second NBA move. Never infer its end by
  // counting days alone. Require the actual signing and the dated charge.
  for (const [url, { id, doc }] of byUrl) {
    const signing = tenDays.get(id);
    if (
      signing?.team !== page.teamCode ||
      signing?.contract !== '10-day' ||
      Date.parse(signing.date) !==
        Date.parse(doc.contract?.signingDate ?? '') ||
      !page.deadCap.some(
        (row) =>
          row.sourceUrl === url &&
          row.amountByYear.some((r) => r.season === page.season && r.amount > 0)
      )
    )
      throw new Error(page.teamCode + ': unexplained roster departure ' + url);
    changed = true;
  }
  // Compare individual current charges. Offsetting corrections can leave
  // Team Salary unchanged but change the two-YOS adjustment for the apron.
  const dead = (team.deadCap ?? []) as {
    playerName: string;
    amountByYear: { season: string; amount: number }[];
  }[];
  const lines = (name: string, amounts: { season: string; amount: number }[]) =>
    amounts
      .filter((r) => r.season === page.season)
      .map((r) => nameKey(name) + ':' + r.amount);
  const before = dead
    .flatMap((r) => lines(r.playerName, r.amountByYear))
    .sort();
  const after = (page.deadCap ?? [])
    .flatMap((r) =>
      lines(r.displayName.split(', ').reverse().join(' '), r.amountByYear)
    )
    .sort();
  return (
    changed ||
    before.length !== after.length ||
    before.some((value, i) => value !== after[i])
  );
}

const nameKey = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[^a-z]/gi, '')
    .toLowerCase();

/** Match a reported former-team charge to the NBA signing, including
 * players who had already left before the first roster capture. */
export function paidTenDaySigning(
  moves: readonly NewMove[],
  team: string,
  name: string,
  reportedTenDay = false
) {
  const matches = moves.filter(
    (m) =>
      m.kind === 'signed' &&
      m.contract === '10-day' &&
      m.team === team &&
      nameKey(name) &&
      m.description
        .split(/ to an? 10-day contract/i)[0]
        .split(/\s+/)
        .slice(-name.trim().split(/\s+/).length)
        .map(nameKey)
        .join('') === nameKey(name)
  );
  const ids = new Set(matches.map((m) => m.nbaPlayerId));
  if (reportedTenDay && !matches.length)
    throw new Error(team + ': missing NBA Ten-Day signing for ' + name);
  if (ids.size > 1 || ids.has(0))
    throw new Error('Ambiguous Ten-Day signing for ' + name);
  return matches;
}

/** Never use a free agent's first (often oldest) contract for an expired
 * Ten-Day. Require the exact dated deal, expiry and matching team charge. */
export function paidTenDayContract(
  history: ReturnType<typeof parseTenDayHistory>,
  signings: readonly NewMove[],
  season: string,
  amount: number,
  asOf: string
) {
  const utc = (date: string | undefined) =>
    date ? Date.parse(date + ' UTC') : NaN;
  const candidates = history.filter(
    (c) =>
      signings.some(
        (m) =>
          m.kind === 'signed' &&
          m.contract === '10-day' &&
          c.signingTeam === m.team &&
          utc(c.signingDate) === Date.parse(m.date)
      ) &&
      c.salariesByYear.length === 1 &&
      c.salariesByYear[0].season === season &&
      c.salariesByYear[0].capHit === amount
  );
  if (candidates.length !== 1)
    throw new Error('Missing or ambiguous dated Ten-Day charge');
  const [contract] = candidates;
  const expires = utc(contract.expires);
  const days = (expires - utc(contract.signingDate)) / 86_400_000 + 1;
  const { salary } = contract.salariesByYear[0];
  if (
    !Number.isSafeInteger(days) ||
    days < 10 ||
    (utc(contract.signingDate) <
      Date.UTC(Number(season.slice(0, 4)) + 1, 0, 5) &&
      contract.signedUsing !== 'Hardship Exception') ||
    expires >= Date.parse(asOf.slice(0, 10)) ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(salary) ||
    salary < amount
  )
    throw new Error('Cannot confirm completed Ten-Day contract and charge');
  return contract;
}
