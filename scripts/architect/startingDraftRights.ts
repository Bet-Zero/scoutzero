/** Reviewed additions to the November simulation. The NBA feed identifies the
 * transaction, not the picks. Recheck its detailed trade rows on first use,
 * then keep the immutable release; a later site's edits cannot rewrite it. */
import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import type { DraftConnectedProgram } from '@/schemas/draftConnectedRights';
import { validateGovernedDraftBaseline } from '@/features/architect/utils/governedDraftWorld.validation';
import { compileSimulationConnectedDraftBaseline } from '@/features/architect/utils/simulationConnectedDraftBaseline';
import { reviewSimulationDraftWindow } from '@/features/architect/utils/draftReview/horizon';
import type { NewMove } from './nbaNewMoves';

const before = 'simulation-current-connected-2026-11-14-v1';
const after = 'simulation-current-connected-2026-12-16-v1';
const trades = [
  {
    date: '2026-12-03',
    from: 'NOP',
    to: 'PHX',
    digest: '4d480071145e4cdc5e2f13ca555b94e15c4b922830026e5ed4dc497ec3bf5383',
  },
  {
    date: '2026-12-11',
    from: 'BKN',
    to: 'NOP',
    digest: 'dc1513c42bc0168f56847bfcdcf8fa9c74ca03d8492c397219f305a05169ec3b',
  },
  {
    date: '2026-12-16',
    from: 'DEN',
    to: 'LAC',
    digest: '06854a6ee5e6a9976b1d86531299edb7d252ae6bf4303f4f3e73bc8d9702af17',
  },
];
const matches = (move: NewMove, trade: (typeof trades)[number]) =>
  move.date === trade.date &&
  move.team === trade.to &&
  move.fromTeam === trade.from &&
  move.includesPicks &&
  !move.nbaPlayerId;

export function verifyPickRows(
  html: string,
  slugs: Readonly<Record<string, string>>
) {
  const $ = load(html);
  const rows = $('table.sw_table__trade tbody tr').toArray();
  for (const trade of trades) {
    const date = new Date(trade.date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    const cells = rows
      .filter(
        (row) =>
          $(row).children('td').first().text().trim() === date &&
          $(row).find('a[href="/teams/' + slugs[trade.from] + '"]').length
      )
      .flatMap((row) => $(row).children('td').toArray())
      .filter(
        (cell) =>
          $(cell).find('a[href="/teams/' + slugs[trade.to] + '"]').length
      );
    const text = $(cells[0]).text();
    const terms = text
      .slice(text.search(/20\d\d [12](st|nd) round/))
      .split(/Trade Exceptions Generated|Cap Hit Sum/)[0]
      .replace(/\s+/g, ' ')
      .trim();
    if (
      cells.length !== 1 ||
      createHash('sha256').update(terms).digest('hex') !== trade.digest
    )
      throw new Error(
        'Missing or changed pick terms for ' + trade.date + ' ' + trade.to
      );
  }
}

function outrightSecond(
  pick: string,
  terms: string,
  digest: string
): DraftConnectedProgram {
  const id = 'delivery-' + pick;
  const entitlementId = 'sim-interest:' + id;
  return {
    id,
    terms,
    sourceRefs: ['pick-source:' + digest],
    originals: [pick],
    interests: [
      { entitlementId, anchorPickId: null, possibleOriginals: [pick], terms },
    ],
    possessionCases: [
      {
        id: id + ':0',
        condition: 'Unconditional',
        allocation: { [pick]: entitlementId },
      },
    ],
  };
}

const first = 'NYK_2027_1st';
const split: DraftConnectedProgram = {
  id: 'nyk-bkn-nop-2027',
  originals: [first],
  sourceRefs: ['pick-source:' + trades[1].digest],
  terms:
    'New York 2027 first goes to Brooklyn at 1–16 and New Orleans at 17–30.',
  interests: ['1–16', '17–30'].map((range, i) => ({
    entitlementId: 'sim-interest:nyk-bkn-nop-2027:' + i,
    anchorPickId: first,
    possibleOriginals: [first],
    terms: 'New York 2027 first only if selected ' + range + '.',
  })),
  possessionCases: ['1–16', '17–30'].map((condition, i) => ({
    id: 'nyk-bkn-nop-2027:' + i,
    condition,
    allocation: { [first]: 'sim-interest:nyk-bkn-nop-2027:' + i },
  })),
};

export function applyReviewedPicks(input: unknown) {
  const base = validateGovernedDraftBaseline(input);
  if (base.releaseId !== before || base.seasonId !== '2026-27')
    throw new Error('Unexpected starting pick release.');
  const cleanFirst = (pick: string, team: string) => {
    const records = base.records.filter((r) => r.ownership.pick.id === pick);
    if (
      records.length !== 1 ||
      records[0].entitlement.holderTeam !== team ||
      records[0].entitlement.underlyingStatus !== 'clean' ||
      records[0].ownership.claims[0].status !== 'owned-unconditionally'
    )
      throw new Error('Unexpected ownership of ' + pick);
    return String(records[0].entitlement.id);
  };
  cleanFirst(first, 'BKN');
  const cle = cleanFirst('CLE_2031_1st', 'DEN');
  const deliveries = [
    outrightSecond('NOP_2033_2nd', 'New Orleans 2033 second', trades[0].digest),
    outrightSecond('BKN_2028_2nd', 'Brooklyn 2028 second', trades[1].digest),
    outrightSecond('SAC_2032_2nd', 'Sacramento 2032 second', trades[2].digest),
  ];
  for (const p of deliveries)
    if (
      Object.values(base.retainedEntitlements).some(
        (e) => e.underlyingPickId === p.originals[0]
      )
    )
      throw new Error('Second already represented: ' + p.originals[0]);
  const d = compileSimulationConnectedDraftBaseline({
    baseline: base,
    appendToRelease: before,
    releaseId: after,
    sourceSha256: trades[1].digest,
    programs: [split, ...deliveries],
    holders: {
      [split.interests[0].entitlementId]: 'BKN',
      [split.interests[1].entitlementId]: 'NOP',
      ...Object.fromEntries(
        deliveries.map((p, i) => [p.interests[0].entitlementId, trades[i].to])
      ),
    },
  });
  for (const record of d.records)
    if (record.ownership.pick.id === first)
      record.ownership.effectiveAt = trades[1].date + 'T00:00:00.000Z';
  const transfer = (
    id: string,
    trade: (typeof trades)[number],
    description: string
  ) => {
    const e = d.retainedEntitlements[id];
    if (e?.holderTeam !== trade.from)
      throw new Error('Unexpected sender of ' + id);
    const sender = d.initialTeams[trade.from];
    const recipient = d.initialTeams[trade.to];
    if (
      !Array.isArray(sender.entitlementIds) ||
      !Array.isArray(recipient.entitlementIds)
    )
      throw new Error('Missing team pick inventory.');
    sender.entitlementIds = sender.entitlementIds.filter(
      (value) => value !== id
    );
    recipient.entitlementIds.push(id);
    e.holderTeam = trade.to;
    e.description = description;
    const record = d.records.find((r) => r.entitlement.id === id);
    if (record) {
      record.entitlement.holderTeam = trade.to;
      record.entitlement.description = description;
      record.ownership.claims[0].team = trade.to;
      record.ownership.effectiveAt = trade.date + 'T00:00:00.000Z';
      for (const source of record.ownership.sources) {
        source.artifactSha256 = trade.digest;
        source.locator = 'pick-transfer:' + trade.date + '/' + id;
      }
    }
    for (const program of d.connectedPrograms ?? []) {
      const interest = program.interests.find((i) => i.entitlementId === id);
      if (!interest) continue;
      interest.terms = description;
      program.sourceRefs.push('pick-source:' + trade.digest);
      program.terms +=
        ' ' +
        trade.date +
        ': ' +
        trade.from +
        ' transferred this interest to ' +
        trade.to +
        ': ' +
        description;
    }
  };
  transfer(cle, trades[2], 'Cleveland 2031 first via Denver');
  transfer(
    'sim-interest:hou-dal-phx-2029:last',
    trades[1],
    '2029 least favorable of Houston, Dallas and Phoenix'
  );
  transfer(
    'sim-interest:lal-mem-2027:counter-BKN',
    trades[1],
    'Lakers 2027 second only if the Lakers first conveys to Memphis. Otherwise Memphis receives this second.'
  );
  d.assumptions?.push({
    id: 'december-draft-terms',
    statement:
      'December trades include the New York 2027 split, the Lakers conditional second, the 2029 pool share and the outright picks. The simulation follows the reported 1–16 / 17–30 split. Conflicting reports of additional fallback seconds are not treated as tradeable assets. Phoenix has a 2032 second-round swap with New Orleans. Its full priority and return terms are unconfirmed, so the swap and related seconds are unavailable.',
  });
  return validateGovernedDraftBaseline(d);
}

export function pendingPickNote(move: string) {
  return {
    id:
      'pending-pick-' +
      createHash('sha256').update(move).digest('hex').slice(0, 24),
    statement: 'Draft consideration pending review, not applied: ' + move,
  };
}

export async function refreshDraftRights(args: {
  draftBytes: Buffer;
  moves: NewMove[];
  asOf: string;
  fetchTrades: () => Promise<string>;
  slugs: Readonly<Record<string, string>>;
}) {
  const draft = JSON.parse(args.draftBytes.toString('utf8'));
  if (draft.releaseId === after && args.asOf.slice(0, 10) < trades[2].date)
    throw new Error('Draft release is newer than the requested snapshot.');
  const due =
    draft.releaseId === before && args.asOf.slice(0, 10) >= trades[2].date;
  if (due) {
    for (const trade of trades)
      if (args.moves.filter((m) => matches(m, trade)).length !== 1)
        throw new Error('Missing or ambiguous pick movement ' + trade.date);
    await args.fetchTrades().then((html) => verifyPickRows(html, args.slugs));
  }
  const result = due ? applyReviewedPicks(draft) : draft;
  const pending = args.moves
    .filter(
      (m) => result.releaseId !== after || !trades.some((t) => matches(m, t))
    )
    .map((m) => m.date + ' ' + m.description);
  const notes: { id: string; statement: string }[] = draft.assumptions;
  const prior = notes
    .filter((a) => a.id.startsWith('pending-pick-'))
    .map((a) => a.id);
  const next = new Set(pending.map((m) => pendingPickNote(m).id));
  if (prior.some((id) => !next.has(id)))
    throw new Error('Pending draft consideration disappeared from the feed.');
  return {
    draft: result,
    changed: due || pending.some((m) => !prior.includes(pendingPickNote(m).id)),
    pending,
  };
}

// A new snapshot needs its own evaluation date in every team's existing
// seven-draft window. Never move an election, boundary or evidence date.
export function atSnapshotDate(input: unknown, asOf: string) {
  const baseline = validateGovernedDraftBaseline(input);
  if (
    (baseline.releaseId === after && asOf.slice(0, 10) < trades[2].date) ||
    baseline.classification !== 'simulation' ||
    baseline.seasonId !== '2026-27' ||
    Date.parse(baseline.asOf) > Date.parse(asOf) ||
    !Number.isFinite(Date.parse(asOf))
  )
    throw new Error('Expected a current-season draft refresh.');
  for (const team of Object.keys(baseline.initialTeams)) {
    const scope = baseline.stepien[team];
    const window = scope?.finiteScope?.simulationWindow;
    if (
      !window ||
      window.firstYear !== 2027 ||
      scope.firstFutureDraftYear !== window.firstYear ||
      Date.parse(window.asOf) > Date.parse(baseline.asOf) ||
      reviewSimulationDraftWindow(window, window.asOf, [2027, 2033]).status !==
        'permits' ||
      reviewSimulationDraftWindow({ ...window, asOf }, asOf, [2027, 2033])
        .status !== 'permits'
    )
      throw new Error('Missing or conflicting draft calendar for ' + team);
    window.asOf = asOf;
  }
  baseline.asOf = asOf;
  return validateGovernedDraftBaseline(baseline);
}
