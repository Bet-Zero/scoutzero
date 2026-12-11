import React, { useState } from 'react';
import { GovernedTradeSalaryBasisZ } from '@/schemas/governedTradeSalaryBasis';
import type { TradeBonusWaiver } from '@/schemas/tradeBonusWaiver';
import { waiveTradeBonus } from '@/features/architect/utils/tradeMachine/utils/tradeBonusWaiver';

type Choice = 'paid' | 'part' | 'all';

interface TradeBonusWaiverInputProps {
  teamLabel: string;
  outgoingPlayers: ReadonlyArray<Record<string, unknown>>;
  waivers: readonly TradeBonusWaiver[];
  disabled: boolean;
  onChange: (playerId: string, waivedAmount: number | null) => void;
}

const dollars = (amount: number) => `$${amount.toLocaleString('en-US')}`;

function playerIdOf(player: Record<string, unknown>): string {
  return String(player.player_id ?? player.playerId ?? player.id ?? '').trim();
}

/** Outgoing players whose trade bonus is payable in this trade. */
function bonusPlayers(players: ReadonlyArray<Record<string, unknown>>) {
  return players.flatMap((player) => {
    const parsed = GovernedTradeSalaryBasisZ.safeParse(
      player.governedTradeSalaryBasis
    );
    const basis = parsed.success ? parsed.data : null;
    const id = playerIdOf(player);
    if (
      !id ||
      basis?.status !== 'ready' ||
      !basis.tradeBonus ||
      basis.tradeBonus.statedBonus <= 0 ||
      basis.tradeBonus.waivedAmount !== undefined
    ) {
      return [];
    }
    return [
      {
        id,
        name: String(player.name ?? player.displayName ?? id),
        basis,
        statedBonus: basis.tradeBonus.statedBonus,
        tradeYearAllocation: basis.tradeBonus.tradeYearAllocation,
      },
    ];
  });
}

/**
 * CBA2-A04.5: a traded player may agree to reduce his trade bonus, including
 * to zero. Each outgoing player with a payable bonus is paid in full unless
 * the user picks a waiver here.
 */
export function TradeBonusWaiverInput({
  teamLabel,
  outgoingPlayers,
  waivers,
  disabled,
  onChange,
}: TradeBonusWaiverInputProps) {
  const [partial, setPartial] = useState<Record<string, boolean>>({});
  const rows = bonusPlayers(outgoingPlayers);
  if (rows.length === 0) return null;

  return (
    <section
      aria-label={`${teamLabel} trade bonuses`}
      className="space-y-2 border-y border-cockpit-edge py-2"
    >
      {rows.map((row) => {
        const waived =
          waivers.find((waiver) => waiver.playerId === row.id)?.waivedAmount ??
          null;
        const choice: Choice =
          waived === null
            ? partial[row.id]
              ? 'part'
              : 'paid'
            : waived >= row.statedBonus
              ? 'all'
              : 'part';
        const preview =
          waived === null ? null : waiveTradeBonus(row.basis, waived);
        const added =
          preview?.ok && preview.basis.tradeBonus
            ? preview.basis.tradeBonus.tradeYearAllocation
            : row.tradeYearAllocation;
        return (
          <div key={row.id} className="text-[11px] text-cockpit-text-secondary">
            <div className="flex items-baseline gap-1">
              <span className="min-w-0 truncate">{row.name}</span>
              <span className="shrink-0">
                trade bonus{' '}
                <span className="text-cockpit-text-primary">
                  {dollars(row.statedBonus)}
                </span>
              </span>
            </div>
            <div className="mt-1 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
              <select
                aria-label={`${row.name} trade bonus`}
                className="h-8 w-full truncate rounded-md border border-cockpit-edge bg-cockpit-raised px-2 text-xs text-cockpit-text-primary outline-none focus:border-cockpit-info disabled:text-cockpit-text-muted"
                disabled={disabled}
                value={choice}
                onChange={(event) => {
                  const next = event.target.value as Choice;
                  setPartial((prev) => ({
                    ...prev,
                    [row.id]: next === 'part',
                  }));
                  if (next === 'paid') onChange(row.id, null);
                  if (next === 'all') onChange(row.id, row.statedBonus);
                  if (next === 'part') onChange(row.id, null);
                }}
              >
                <option value="paid">Paid in full</option>
                <option value="part">Waive part</option>
                <option value="all">Waive all</option>
              </select>
              {choice === 'part' && (
                <div className="flex h-8 items-center rounded-md border border-cockpit-edge bg-cockpit-raised px-2 focus-within:border-cockpit-info">
                  <span className="mr-1 text-cockpit-text-muted">Waive $</span>
                  <input
                    aria-label={`${row.name} trade bonus waived`}
                    className="min-w-0 flex-1 bg-transparent text-right text-xs text-cockpit-text-primary outline-none"
                    disabled={disabled}
                    inputMode="numeric"
                    min="1"
                    max={row.statedBonus}
                    placeholder="0"
                    step="1"
                    type="number"
                    value={waived ?? ''}
                    onChange={(event) => {
                      const raw = event.target.value;
                      const amount =
                        raw === '' ? null : Math.floor(Number(raw));
                      if (amount === null || amount <= 0) {
                        onChange(row.id, null);
                      } else if (Number.isFinite(amount)) {
                        onChange(row.id, Math.min(amount, row.statedBonus));
                      }
                    }}
                  />
                </div>
              )}
            </div>
            <div className="mt-1 text-cockpit-text-muted">
              Receiving team adds {dollars(added)} this season
            </div>
          </div>
        );
      })}
    </section>
  );
}
