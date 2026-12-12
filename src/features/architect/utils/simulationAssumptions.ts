/**
 * Every named SIMULATION assumption a world can rest on, in one list the
 * product shows (V1 item D4). Each entry restates a rule already applied in
 * code; the statements are taken from, or summarise, the module that applies
 * it, so the list cannot claim more than the engine does.
 */
import { SIMULATION_DRAFT_ASSUMPTIONS } from './simulationDraftBaseline';
import { SIMULATION_TAX_SALARY_ASSUMPTION } from './simulationFinancialInputs';
import { SIMULATION_MINIMUM_UPLIFT_ASSUMPTION } from './simulationMinimumUplift';
import { SIMULATION_TRADE_DEADLINE_ASSUMPTION } from './governedSeason/simulationTradeDeadline';

export type SimulationAssumptionArea = 'Money' | 'Trades' | 'Draft picks';

export interface SimulationAssumption {
  readonly id: string;
  readonly area: SimulationAssumptionArea;
  readonly title: string;
  readonly statement: string;
}

const MONEY: readonly SimulationAssumption[] = [
  {
    id: 'unidentified-grievance-and-tenders',
    area: 'Money',
    title: 'Grievances and Required Tenders',
    statement:
      'Unidentified grievance exposure (CBA2-C07.4) and first-round Required Tenders (CBA2-C07.8) are assumed not applicable where no liability or credible signal is recorded. Known liabilities still count.',
  },
  {
    id: 'unknown-bonuses-none',
    area: 'Money',
    title: 'Unknown bonuses',
    statement:
      'Performance bonuses that are not in the public record count as $0 (CBA2-C07.2). Known bonuses still count.',
  },
  {
    id: 'minimum-uplift',
    area: 'Money',
    title: 'Minimum contract uplift',
    statement: SIMULATION_MINIMUM_UPLIFT_ASSUMPTION,
  },
  {
    id: 'tax-salary-baseline',
    area: 'Money',
    title: 'Tax Salary starting point',
    statement: SIMULATION_TAX_SALARY_ASSUMPTION,
  },
  {
    id: 'empty-cash-ledger',
    area: 'Money',
    title: 'Cash already moved this season',
    statement:
      'No cash was paid or received in trades during 2025-26 before the world date unless the world records it, so the full annual cash limits (CBA2-A08.4 to A08.6) are available at the start.',
  },
];

const TRADES: readonly SimulationAssumption[] = [
  {
    id: 'starting-roster-acquisitions',
    area: 'Trades',
    title: 'Starting-roster acquisition history',
    statement:
      'For a newly built June 5, 2026 SIMULATION baseline, no unreported exception acquisition in the preceding two months is assumed for its original roster. Known dated signings and recorded aggregation restrictions override that assumption. A signing with an unknown method is conservatively treated as using an exception. Every subsequent governed trade records its actual acquisition method and world date; copies preserve that history. Older worlds without this baseline record need acquisition input for aggregation.',
  },
  {
    id: 'minimum-stacking-classification',
    area: 'Trades',
    title: 'Minimum-player stacking',
    statement:
      'After the Regular Season, the minimum-stacking rule uses next season’s Contract compensation. A retained Minimum Exception signing is treated as paying the applicable minimum in every covered season. Other methods are not automatically treated as above the minimum: without an exact applicable minimum table cell, classification stays unknown and blocks a three-or-more-player aggregation with fewer players returning when it could exceed the one-minimum limit.',
  },
  {
    id: 'bonus-classification-as-labeled',
    area: 'Trades',
    title: 'Performance bonuses in trades',
    statement:
      'A traded player’s Performance Bonuses use the likely/unlikely label in his Contract record: a Likely Bonus counts in trade Salary (CBA2-C06.1) and an Unlikely Bonus counts only in Apron Team Salary (CBA2-C06.2, CBA2-C06.3). The CBA re-tests each bonus against the preceding season of each team in the trade (CBA2-A03.7); the bonus criteria needed for that re-test are not in the record, so the label is not re-tested.',
  },
  {
    id: 'regular-season-daily-earning',
    area: 'Trades',
    title: 'Salary earned by trade date',
    statement:
      'A trade bonus is figured on the Salary a player has left to earn (CBA2-A04.16), and a partly protected Salary is reduced by its unearned unprotected part before January 8 (CBA2-A03.1). The CBA does not spell out how much of the current season’s Salary is already earned on a given date, so it is treated as earned evenly across the Regular Season’s days: earned share = Regular Season days before the trade ÷ all Regular Season days. This is the same day count the CBA uses for prorated amounts (CBA2-C19.16, CBA2-C13.23).',
  },
  {
    id: 'first-game-within-first-week',
    area: 'Trades',
    title: 'Guarantee at the first game',
    statement:
      'Some Contracts gain protection at the Team’s first Regular Season game. The record names the game, not its date, and Team schedules are not stored. Before the League’s opening day the protection has not started. From seven days after opening day every Team is treated as having played its first game, so the protection counts. In the first week it still needs input.',
  },
  {
    // Owner said in chat (2026-12-12): apply the January 10 guarantee rule to
    // Contracts whose record lists no guarantee date.
    id: 'unlisted-protection-steps-none',
    area: 'Trades',
    title: 'Guarantee date not listed',
    statement:
      'Every Season\u2019s Base Compensation becomes fully protected on January 10 (CBA2-R02.2). When a Contract record shows a Season as not fully protected and lists no guarantee date, that Season is treated as having no earlier guarantee date: the recorded protected amount holds until January 10, and the full Salary is protected from then on.',
  },
  {
    // Owner said in chat (2026-12-12): build the poison-pill rule from the
    // signed extensions' recorded salaries.
    id: 'rookie-extension-fixed-salary',
    area: 'Trades',
    title: 'Poison pill on a signed Rookie Scale Extension',
    statement:
      'Until a signed Rookie Scale Extension starts, a team acquiring the player counts his current Salary as the average of this Season\u2019s Salary and each extended Season\u2019s (CBA2-A03.5); the sending team\u2019s amount is unchanged. An extension can be written as a percentage of a future Salary Cap, which the CBA then sets from 104.5% of the current Salary Cap (CBA2-A03.6). The record stores dollar amounts; a percentage is used only where the owner has recorded one. An extension with no recorded percentage whose first Salary is below 25% of the current Salary Cap is treated as fixed dollar amounts; a larger one may be a maximum written as a percentage and still needs input.',
  },
  {
    id: 'minimum-scale-yearly-rounding',
    area: 'Trades',
    title: 'Minimum salary table rounding',
    statement:
      'Each season\u2019s Minimum Annual Salary Scale is the previous one grown by that season\u2019s Salary Cap increase, starting from the CBA\u2019s Exhibit C baseline and the 2022-23 Salary Cap of $123.655 million (CBA I \u00a71(jj)). The CBA does not say how to round, so each season\u2019s amounts are rounded to the whole dollar before the next increase. This reproduces the minimum amounts recorded in the contract data. The League repays a one-year Minimum Contract\u2019s Salary above the two-YOS minimum for players with three or more Years of Service (CBA2-C05.3), and that repayment is left out of the unearned Salary a trade can remove (CBA2-A03.12).',
  },
  {
    id: 'rest-of-season-minimum-rounding',
    area: 'Trades',
    title: 'Minimum salary for a mid-season signing',
    statement:
      'A one-year Minimum Contract signed after the Regular Season began pays the minimum multiplied by the Regular Season days left from the signing day, divided by all Regular Season days (CBA2-C19.16). The CBA does not say how to round, so the result is rounded to the whole dollar, half up. This reproduces the amounts recorded in the contract data. The player earns his Salary from the signing day.',
  },
  {
    id: 'extension-trade-bonus-original-term',
    area: 'Trades',
    title: 'Trade bonus and a signed Extension',
    statement:
      'When a player with a trade bonus has signed an Extension that has not started, the CBA lets the two sides keep the bonus off the Extension\u2019s years (CBA2-A04.10). If the Extension record lists no trade bonus, the bonus is treated as not covering the Extension: a trade now uses only the Base Compensation left in the original Contract (CBA2-A04.11) and spreads the bonus over the original Contract\u2019s years (CBA2-A04.24). An Extension that lists the same trade bonus covers both terms (CBA2-A04.25).',
  },
  {
    id: 'poison-pill-with-trade-bonus',
    area: 'Trades',
    title: 'Poison pill with a trade bonus',
    statement:
      'When a trade pays a trade bonus on a player whose signed Rookie Scale Extension has not started, the acquiring team\u2019s poison-pill average (CBA2-A03.5) counts each Season\u2019s share of the bonus as Salary in that Season (CBA2-A04.15), as the Contract stands once the bonus is paid. The CBA does not say this in so many words.',
  },
  {
    id: 'trade-bonus-not-waived',
    area: 'Trades',
    title: 'Trade bonus not waived',
    statement:
      'A player may waive all or part of a trade bonus for a given trade (CBA2-A04.5). Unless a waiver is entered, the player is treated as taking the full bonus.',
  },
  {
    id: 'trade-bonus-prior-trade',
    area: 'Trades',
    title: 'Trade bonus after an earlier trade',
    statement:
      'A trade bonus is payable only on the first trade of the Contract (CBA2-A04.2) and never more than once (CBA2-A04.18). A player now on a team other than the one that signed the Contract is treated as already traded on it, so no bonus is due.',
  },
  {
    id: 'rookie-likely-bonus-in-salary',
    area: 'Trades',
    title: 'Rookie first-year bonus inside salary',
    statement:
      'First-round picks are often signed at 120% of their Rookie Scale amount, with part of that total set as a Likely Bonus for Summer League and conditioning. When a Rookie Scale Contract records the full amount as its salary and cap hit, lists the Likely Bonus, and protects only the rest, the protected part is treated as Base Compensation and the cap hit as Salary (CBA2-C06.1).',
  },
  {
    id: 'earlier-trade-bonus-in-cap-hit',
    area: 'Trades',
    title: 'Earlier trade bonus in the cap hit',
    statement:
      'A trade bonus paid on an earlier trade becomes part of Salary (CBA2-A04.15), but the record has no separate field for it. When a Contract with a trade bonus is no longer with its signing team and its cap hit exceeds Base Compensation plus the Likely Bonus by up to 15% of Base Compensation, the difference is treated as that earlier bonus and the cap hit as Salary.',
  },
  {
    id: 'contracted-cap-percent-from-salary',
    area: 'Trades',
    title: 'Contracted Salary-Cap percentage from Salary',
    statement:
      'For the trade-bonus maximum (CBA2-A04.9), a Higher Max or Rookie Scale Extension Contract (under seven Years of Service), or a Designated Veteran Contract (seven to nine), uses its contracted Salary-Cap percentage. The record does not store that percentage, so it is read from the first Season: Salary (with the Likely Bonus) exactly a whole-hundredth percentage between 25% and 35% of that Season\u2019s official Salary Cap. A Contract whose first Season is below 25% of its Salary Cap is treated as having none and uses the ordinary maximum; otherwise an unreadable percentage still needs input.',
  },
  {
    id: 'june5-postseason-rosters',
    area: 'Trades',
    title: 'June 5 postseason rosters',
    statement:
      'On June 5, 2026, New York and San Antonio are still in the Finals (NBA Communications, 2026 Finals game notes). Their Standard Contract players are treated as postseason roster members and cannot be traded; Two-Way players are not postseason roster members. Other teams have finished. This conservative roster assumption can block a player who was omitted from a finalist’s postseason roster.',
  },
  {
    id: 'exception-proration-reserve',
    area: 'Trades',
    title: 'Exception balance after January 10',
    statement:
      'Exception-use dates before this world are incomplete. After the trade deadline, we reserve the maximum January 10 daily reduction, using the full annual exception as the January 10 unused upper bound, and subtract all recorded use. Reduction stops at the Regular Season end; available dollars round down. This can refuse a trade that exact dated use would permit. The full unused balance remains available through the deadline.',
  },
  {
    id: SIMULATION_TRADE_DEADLINE_ASSUMPTION.id,
    area: 'Trades',
    title: 'Trade deadline',
    statement: SIMULATION_TRADE_DEADLINE_ASSUMPTION.statement,
  },
];

const DRAFT_TITLES: Record<
  (typeof SIMULATION_DRAFT_ASSUMPTIONS)[number]['id'],
  string
> = {
  'june5-reported-holder': 'Who holds each pick',
  'complete-league-inventory': 'Complete pick inventory',
  'unconditional-transfer-only': 'Which picks can be traded',
  'apron-history-scoped': 'Apron history for frozen picks',
};

const DRAFT: readonly SimulationAssumption[] = SIMULATION_DRAFT_ASSUMPTIONS.map(
  (assumption) => ({
    id: assumption.id,
    area: 'Draft picks' as const,
    title: DRAFT_TITLES[assumption.id],
    statement: assumption.statement,
  })
);

export interface SimulationWorldMarkers {
  simulationFinancialBaseline?: {
    classification?: unknown;
    asOf?: unknown;
  } | null;
  draftBaseline?: { classification?: unknown; assumptions?: unknown } | null;
}

/** The assumptions that apply to a world, or none when it is not SIMULATION. */
export function simulationAssumptionsForWorld(
  metadata: SimulationWorldMarkers | null | undefined
): readonly SimulationAssumption[] {
  const money =
    metadata?.simulationFinancialBaseline?.classification === 'SIMULATION';
  const draft = metadata?.draftBaseline?.classification === 'simulation';
  const asOf = metadata?.simulationFinancialBaseline?.asOf;
  const current =
    typeof asOf === 'string' && asOf >= '2026-07-01' && asOf < '2027-07-01';
  const financial = [
    ...MONEY,
    ...TRADES,
    ...(current
      ? [
          {
            id: 'historical-contract-timing-context',
            area: 'Trades' as const,
            title: 'Prior salary for trade eligibility',
            statement:
              'Current Contract terms take precedence. When they omit prior compensation, this simulation may reuse an uncontradicted salary row from the accepted June 5, 2026 Contract history, observed before the new signing. That history supplies only prior salary for signing and extension trade limits; it never replaces current rosters or books. Conflicting rows, missing signing-day cap facts and unavailable league amounts remain needs-input.',
          },
          {
            id: 'unrecorded-cap-hold-amounts',
            area: 'Money' as const,
            title: 'Cap holds without a recorded amount',
            statement:
              'Some cap holds for the current season have no amount in the rights records yet. On those teams the salary screens show Team Salary as Needs input. Trade checks still count each such hold at the amount published by the salary website, so trades for those teams stay possible; a different true amount could change whether a trade is allowed.',
          },
          {
            id: 'conflicting-source-guarantees',
            area: 'Money' as const,
            title: 'Conflicting public guarantees',
            statement:
              'Where a public guaranteed amount exceeds the reported salary, its guarantee is unknown in this world. Original values stay in the retained Contract record; salary, cap hit and bonuses are unchanged. Affected current Contracts need clarified inputs before they can be traded. Unrelated players are not blocked by that protection-field conflict.',
          },
        ]
      : []),
    ...(typeof asOf === 'string' && asOf.slice(0, 10) === '2026-11-14'
      ? [
          {
            id: 'current-porzingis-pay-withholding',
            area: 'Money' as const,
            title: 'Porziņģis pay withholding',
            statement:
              'The November 14, 2026 starting package retains Porziņģis’s full $20 million salary. ESPN’s November 4 report says Golden State is withholding pay, without a current player/union dispute or contract voiding. This simulation grants no salary relief, grievance adjustment or Disabled Player Exception from that report; final Tax Salary remains unknown.',
          },
          {
            id: 'current-minnesota-hard-cap',
            area: 'Money' as const,
            title: 'Minnesota hard-cap correction',
            statement:
              'The November 14, 2026 starting package uses a Second Apron hard cap for Minnesota, based on reported salary aggregation and Taxpayer MLE use. This corrects a conflicting public First Apron label that its current payroll exceeds. The source conflict and supporting reports are retained; this is a named simulation determination.',
          },
        ]
      : []),
  ]
    .filter((a) => !current || a.id !== 'june5-postseason-rosters')
    .map((a) => {
      if (!current) return a;
      const statements: Record<string, string> = {
        'minimum-uplift':
          SIMULATION_MINIMUM_UPLIFT_ASSUMPTION +
          ' For older low-salary contracts, current service minus contract age is used only when coherent. Missing earlier minimum cells use the stated upper bound; where interrupted service makes entry YOS unknown, the contract is conservatively treated as potentially qualifying and marked unknown. A retained above-minimum annual contract is not reclassified from its smaller stretched dead-money installment.',
        'tax-salary-baseline':
          'Final 2026–27 Tax Salary is not yet known: its governing baseline is the start of the last Regular Season game. Current Team Salary and Apron Team Salary are evaluated for trades; a future tax assessment is not invented.',
        'empty-cash-ledger':
          'Pre-world 2026–27 cash totals have not been established. Trades involving cash require the missing annual ledger; no-cash trades do not assume that the full cash allowance remains.',
        'starting-roster-acquisitions':
          'Known dated signings and saved-world trades control acquisition restrictions. Starting players without a dated acquisition history need that input before restricted aggregation; no June 5 clearance is carried into this world.',
      };
      return statements[a.id] ? { ...a, statement: statements[a.id] } : a;
    });
  const supplied = metadata?.draftBaseline?.assumptions;
  const draftAssumptions: readonly SimulationAssumption[] = Array.isArray(
    supplied
  )
    ? supplied
        .filter(
          (a): a is { id: string; statement: string } =>
            !!a && typeof a.id === 'string' && typeof a.statement === 'string'
        )
        .map((a) => ({
          ...a,
          area: 'Draft picks',
          title:
            DRAFT_TITLES[a.id as keyof typeof DRAFT_TITLES] ??
            'Draft starting state',
        }))
    : DRAFT;
  return [...(money ? financial : []), ...(draft ? draftAssumptions : [])];
}
