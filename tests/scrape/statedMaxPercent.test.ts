import { describe, expect, it } from 'vitest';
import { statedMaxPercentFromNote } from '../../player-scrape/contracts/scripts/parse_player';

describe('the maximum-contract percentage a contract note states', () => {
  it('reads each wording the contract pages use', () => {
    expect(
      statedMaxPercentFromNote('CONTRACT NOTE: 25% Maximum Contract')
    ).toEqual({ percent: 25, estimated: false });
    expect(
      statedMaxPercentFromNote('CONTRACT NOTE: 35% Maximum contract')
    ).toEqual({ percent: 35, estimated: false });
    expect(
      statedMaxPercentFromNote('CONTRACT NOTE: Maximum Contract (25%)')
    ).toEqual({ percent: 25, estimated: false });
    expect(
      statedMaxPercentFromNote('CONTRACT NOTE: 25% Maximum Salary')
    ).toEqual({ percent: 25, estimated: false });
  });

  it('marks a note that calls the percentage an estimate', () => {
    expect(
      statedMaxPercentFromNote('CONTRACT NOTE: Estimated 35% Maximum Salary')
    ).toEqual({ percent: 35, estimated: true });
    expect(
      statedMaxPercentFromNote(
        'CONTRACT NOTE: Estimated max contract (35% of the cap)'
      )
    ).toEqual({
      percent: 35,
      estimated: true,
    });
  });

  it('gives nothing for a note without a maximum percentage', () => {
    expect(
      statedMaxPercentFromNote(
        'TRADE KICKER : 15% of the remaining Base Salary'
      )
    ).toBeNull();
    expect(
      statedMaxPercentFromNote(
        'Likely Incentives: Summer League and Summer Conditioning'
      )
    ).toBeNull();
    expect(statedMaxPercentFromNote('')).toBeNull();
  });
});
