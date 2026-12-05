import assert from 'node:assert/strict';
import test from 'node:test';
import { mleSlotForAmount } from '../../team-scrape/team-data/scripts/mleSlot.ts';

test('each official 2026-27 MLE amount names its type and slot', () => {
  assert.deepEqual(mleSlotForAmount('2026-27', 15_044_000), {
    slot: 'mle',
    type: 'Non-Taxpayer',
  });
  assert.deepEqual(mleSlotForAmount('2026-27', 6_064_000), {
    slot: 'taxpayerMle',
    type: 'Taxpayer',
  });
  assert.deepEqual(mleSlotForAmount('2026-27', 9_366_000), {
    slot: 'room',
    type: 'Room',
  });
});

test('an amount that matches no official figure is never given a type', () => {
  assert.equal(mleSlotForAmount('2026-27', 14_104_000), null); // a 2025-26 amount
  assert.equal(mleSlotForAmount('2026-27', 0), null);
  assert.equal(mleSlotForAmount('2026-27', undefined), null);
});

test('only seasons with official amounts are used', () => {
  // 2027-28 figures are projections, not official amounts.
  assert.equal(mleSlotForAmount('2027-28', 6_398_000), null);
});
