/** Reconcile source rows before the normal salary-book and release checks.
 * Never infer a signing team from the last team to carry dead salary. */
import { getScaleForSeason } from '@/features/architect/data/minimumSalaryScales';
import {
  minimumSigningSeasonDays,
  prorateSigningMinimum,
} from '@/features/architect/utils/signings/minimumSigningProration';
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
    if (!held.length && received.length === 1) {
      // A corrected team page must agree with its player page as well.
      rerouted.set(received[0].sourceUrl!, check);
      continue;
    }
    if (held.length !== 1 || received.length)
      throw new Error('Ambiguous roster for ' + check.playerId);
    verifyPage(from);
    verifyPage(to);
    const row = held[0];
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
    from.roster = from.roster.filter((r) => r !== row);
    to.roster.push(row);
    const future = from.capHolds.filter(
      (h) => h.sourceUrl === row.sourceUrl && h.season && h.season > from.season
    );
    from.capHolds = from.capHolds.filter((h) => !future.includes(h));
    to.capHolds.push(...future);
    adjust(from, -charge.capHit, -charge.salary);
    adjust(to, charge.capHit, charge.salary);
    rerouted.set(row.sourceUrl!, check);
  }
  for (const page of pages.values()) {
    const twoWays = page.roster.filter((r) => r.charge?.twoWay);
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
  if (check && c.signingTeam !== check.team) {
    if (
      doc.playerId !== check.playerId ||
      doc.teamCode !== check.team ||
      c.signingTeam !== check.reportedTeam ||
      Date.parse(c.signingDate) !== Date.parse(check.date) ||
      c.signedUsing !== 'Minimum Salary Exception' ||
      c.salariesByYear.length !== 1 ||
      doc.futureContract ||
      salary.capHit !== charge.capHit ||
      salary.salary !== charge.salary ||
      salary.guaranteedAmount !== charge.guaranteed
    )
      throw new Error('Inconsistent signing record for ' + doc.playerId);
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
