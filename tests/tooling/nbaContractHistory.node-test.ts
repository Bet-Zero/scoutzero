import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyMovement,
  extensionAwards,
  matchingSigning,
  transactionsByPlayer,
  type MovementRow,
} from '../../scripts/architect/nbaContractHistory.ts';

const DEN = 1610612743;
const ORL = 1610612753;
const row = (over: Partial<MovementRow>): MovementRow => ({
  Transaction_Type: 'Signing',
  TRANSACTION_DATE: '2024-10-21T00:00:00',
  TRANSACTION_DESCRIPTION: 'Denver Nuggets re-signed forward Aaron Gordon to a Veteran Extension.',
  TEAM_ID: DEN,
  PLAYER_ID: 203932,
  ...over,
});

test('signings keep the contract kind the NBA names, not its wording', () => {
  assert.deepEqual(classifyMovement(row({})), {
    date: '2024-10-21',
    kind: 're-signed',
    team: 'DEN',
    contract: 'veteran-extension',
  });
  const kinds = [
    ['signed guard X to a Rookie Scale Extension.', 'rookie-scale-extension'],
    ['signed guard X to a Two-Way Contract.', 'two-way'],
    ['signed guard X to a 10-Day Contract.', '10-day'],
    ['signed guard X to a Rest-of-Season Contract.', 'rest-of-season'],
    ['signed guard X to a Rookie Scale Contract.', 'rookie-scale'],
    ['signed guard X to a Contract.', 'standard'],
    ['signed guard X to something new.', 'other'],
  ] as const;
  for (const [text, contract] of kinds) {
    const fact = classifyMovement(row({ TRANSACTION_DESCRIPTION: `Denver Nuggets ${text}` }));
    assert.equal(fact.contract, contract, text);
    assert.equal(fact.kind, 'signed');
  }
});

test('trades name both teams; waivers, claims and conversions are typed', () => {
  assert.deepEqual(
    classifyMovement(
      row({
        Transaction_Type: 'Trade',
        TRANSACTION_DATE: '2021-03-25T00:00:00',
        TRANSACTION_DESCRIPTION: 'Denver Nuggets received forward Aaron Gordon from Orlando Magic.',
        Additional_Sort: ORL,
      })
    ),
    { date: '2021-03-25', kind: 'traded', team: 'DEN', fromTeam: 'ORL' }
  );
  assert.equal(classifyMovement(row({ Transaction_Type: 'Waive' })).kind, 'waived');
  assert.equal(classifyMovement(row({ Transaction_Type: 'AwardOnWaivers' })).kind, 'claimed');
  assert.equal(
    classifyMovement(
      row({
        Transaction_Type: 'ContractConverted',
        TRANSACTION_DESCRIPTION: 'X converted the contract of guard Y to a Two-Way Contract.',
      })
    ).kind,
    'converted-to-two-way'
  );
  assert.equal(
    classifyMovement(
      row({
        Transaction_Type: 'ContractConverted',
        TRANSACTION_DESCRIPTION: 'X converted the contract of guard Y to an NBA Contract.',
      })
    ).kind,
    'converted-to-standard'
  );
});

test('only transactions on or before the start date are kept, oldest first', () => {
  const map = transactionsByPlayer(
    [
      row({ TRANSACTION_DATE: '2026-12-03T00:00:00' }),
      row({ TRANSACTION_DATE: '2024-10-21T00:00:00' }),
      row({ TRANSACTION_DATE: '2021-09-27T00:00:00' }),
      row({ PLAYER_ID: 0 }), // draft consideration: no player
    ],
    '2026-11-14'
  );
  assert.deepEqual(
    map.get(203932)?.map((entry) => entry.date),
    ['2021-09-27', '2024-10-21']
  );
  assert.equal(map.size, 1);
});

test('extension awards: MVP, DPOY and All-NBA through the season, nothing else', () => {
  const awards = extensionAwards(
    [
      { DESCRIPTION: 'All-NBA', ALL_NBA_TEAM_NUMBER: '1', SEASON: '2023-24' },
      { DESCRIPTION: 'NBA Most Valuable Player', SEASON: '2023-24' },
      { DESCRIPTION: 'NBA Defensive Player of the Year', SEASON: '2019-20' },
      { DESCRIPTION: 'NBA All-Star', SEASON: '2023-24' },
      { DESCRIPTION: 'NBA Most Valuable Player', SEASON: '2026-27' },
    ],
    '2025-26'
  );
  assert.deepEqual(awards, [
    { season: '2019-20', award: 'DPOY' },
    { season: '2023-24', award: 'ALL_NBA', allNbaTeam: 1 },
    { season: '2023-24', award: 'MVP' },
  ]);
});

test('a salary-site signing date matches the nearest NBA signing within three days', () => {
  const history = [
    { date: '2024-10-01', kind: 're-signed' as const, team: 'LAC', contract: 'veteran-extension' as const },
    { date: '2021-10-12', kind: 're-signed' as const, team: 'LAC', contract: 'veteran-extension' as const },
    { date: '2024-09-28', kind: 'traded' as const, team: 'LAC' },
  ];
  assert.equal(matchingSigning(history, '2024-09-29')?.date, '2024-10-01');
  assert.equal(matchingSigning(history, '2024-09-27'), null); // four days: no match
  assert.equal(matchingSigning(history, null), null);
});

test('possible roster seasons: camp waivers before opening night do not count', async () => {
  const { possibleRosterSeasons } = await import('../../scripts/architect/nbaContractHistory.ts');
  const windows = {
    '2023-24': { first: '2023-10-24', last: '2024-04-14' },
    '2024-25': { first: '2024-10-22', last: '2025-04-13' },
    '2025-26': { first: '2025-10-21', last: '2026-04-12' },
  };
  const t = (date: string, kind: 'signed' | 'waived' | 'traded') => ({ date, kind, team: 'POR' });
  // Javonte Cooke: waived in camp twice, then a two-way that reached the season.
  assert.deepEqual(
    possibleRosterSeasons(
      [t('2023-10-21', 'waived'), t('2024-10-12', 'waived'), t('2025-10-17', 'waived'), t('2025-10-20', 'signed'), t('2026-03-02', 'waived')],
      windows
    ),
    ['2025-26']
  );
  // A contract with no later waiver could still be running every season after.
  assert.deepEqual(possibleRosterSeasons([t('2023-07-06', 'signed')], windows), [
    '2023-24',
    '2024-25',
    '2025-26',
  ]);
  // Signed after a season ended: nothing that season.
  assert.deepEqual(possibleRosterSeasons([t('2026-07-03', 'signed')], windows), []);
  // No transactions: the feed cannot tell.
  assert.equal(possibleRosterSeasons([], windows), null);
});
