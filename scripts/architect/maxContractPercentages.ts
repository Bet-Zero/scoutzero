/**
 * The Salary-Cap percentage of each maximum contract that starts after the
 * current Season (scripts/architect/data/contract-max-percentages-<date>.json).
 *
 * The file records, for every such rostered contract, what was collected:
 * the Seasons the contract page tags "Max", the percentage the page's note
 * states (or the owner gave, when the note states none) and where it came
 * from. Each Max Season gets its percentage as a contract-page correction
 * (`capPercent`, contractCorrections.ts): the first Max Season is the stated
 * percentage, a later one the same percentage scaled by its Salary.
 *
 * The build stops when a rostered contract starting after the current Season
 * is missing from the file, or when one with Max Seasons has no percentage:
 * that percentage is collected, never guessed.
 */
import { selectedObservations } from '../../src/features/architect/utils/contractSource/contractSourceReleaseBuilder';
import type { ContractCorrection } from '../../src/features/architect/utils/contractSource/contractCorrections';
import type { ContractSourceRelease } from '../../src/schemas/contractSourceRelease';

export type MaxPercentSource =
  | 'contract note'
  | 'contract note (estimated)'
  | 'owner';

export type MaxContractPercentage = {
  playerId: string;
  contractPath: 'contract' | 'futureContract';
  startSeason: string;
  signingDate: string;
  /** Seasons the contract page tags "Max"; empty for a contract with none. */
  maxSeasons: string[];
  /** Percentage of the Salary Cap in the first Max Season; null without Max Seasons. */
  percent: number | null;
  percentSource: MaxPercentSource | null;
  /** The page's note as read, or the owner's words. */
  note: string;
};

export type MaxContractPercentagesFile = {
  throughDate: string;
  recordedAt: string;
  /** When and where the pages were read, without naming the provider. */
  source: string;
  note?: string;
  contracts: MaxContractPercentage[];
};

const MAX_PERCENTS = new Set([25, 30, 35]);

type Page = { startSeason?: unknown; salariesByYear?: unknown };

function pagesOf(release: ContractSourceRelease) {
  return selectedObservations(release.observations).map(
    (observation) =>
      JSON.parse(observation.artifactContent) as Record<string, unknown>
  );
}

const startYear = (season: unknown) =>
  typeof season === 'string' && /^\d{4}-\d{2}$/.test(season)
    ? Number(season.slice(0, 4))
    : null;

/**
 * The capPercent corrections the file gives the contract pages. Stops on a
 * rostered contract starting after the current Season that the file does not
 * list, and on a listed contract with Max Seasons but no percentage.
 */
export function maxPercentCorrections(
  release: ContractSourceRelease,
  file: MaxContractPercentagesFile
): ContractCorrection[] {
  const pages = pagesOf(release);
  const key = (playerId: string, path: string, start: unknown) =>
    `${playerId}|${path}|${start}`;
  const listed = new Set(
    file.contracts.map((entry) =>
      key(entry.playerId, entry.contractPath, entry.startSeason)
    )
  );
  // salaryCapYear 2027 is the 2026-27 Season: a contract starting 2027-28 or later.
  const missing = pages.flatMap((raw) =>
    (['contract', 'futureContract'] as const).flatMap((path) => {
      const page = raw[path] as Page | undefined;
      const year = startYear(page?.startSeason);
      return year !== null &&
        year >= release.salaryCapYear &&
        !listed.has(key(String(raw.playerId), path, page!.startSeason))
        ? [`${raw.playerId} (${path} from ${page!.startSeason})`]
        : [];
    })
  );
  if (missing.length)
    throw new Error(
      `No maximum-contract percentage collected for: ${missing.join(', ')}. Record its Max Seasons and percentage in the contract-max-percentages file.`
    );

  return file.contracts.flatMap((entry): ContractCorrection[] => {
    const label = `${entry.playerId} (${entry.contractPath} from ${entry.startSeason})`;
    if (!entry.maxSeasons.length) {
      if (entry.percent !== null)
        throw new Error(
          `Maximum-contract percentage for ${label} names no Max Season.`
        );
      return [];
    }
    if (
      entry.percent === null ||
      !MAX_PERCENTS.has(entry.percent) ||
      !entry.percentSource
    )
      throw new Error(
        `Maximum contract ${label} has Max Seasons but no collected percentage (25, 30 or 35) and source.`
      );
    const page = pages.find((raw) => raw.playerId === entry.playerId)?.[
      entry.contractPath
    ] as Page | undefined;
    if (!page || page.startSeason !== entry.startSeason)
      throw new Error(
        `Maximum-contract percentage for ${label} matches no contract page.`
      );
    const rows = (
      Array.isArray(page.salariesByYear) ? page.salariesByYear : []
    ) as {
      season?: unknown;
      salary?: unknown;
    }[];
    const salaryIn = (season: string) => {
      const salary = rows.find((row) => row.season === season)?.salary;
      if (typeof salary !== 'number' || !(salary > 0))
        throw new Error(
          `Maximum contract ${label} has no Salary for ${season}.`
        );
      return salary;
    };
    const first = salaryIn(entry.maxSeasons[0]);
    const percent = entry.percent;
    return [
      {
        playerId: entry.playerId,
        contractPath: entry.contractPath,
        appliesTo: 'contract-pages',
        source: `${entry.percentSource}, ${file.source}`,
        note: `${percent}% of the Salary Cap in ${entry.maxSeasons[0]} (${entry.note}); each later Max Season scales it by its Salary.`,
        changes: entry.maxSeasons.map((season) => ({
          season,
          field: 'capPercent' as const,
          from: null,
          to: Math.round(((percent * salaryIn(season)) / first) * 10) / 10,
        })),
      },
    ];
  });
}
