import type {
  PreviewAuthorityLike,
  SnapshotValidationDetailsLike,
} from './validationPresentationTypes';

export type YearKeyLike = string | number | null | undefined;
export type ExportDateLike = string | number | Date | null | undefined;

export interface TradePreviewTeamCoreLike {
  id?: string | number;
  teamId?: string | number;
  teamName?: string;
}

export interface TradePreviewPlayerLike {
  id?: string | number;
  player_id?: string | number;
  name?: string;
  baseSalary?: number | null;
  salary?: number | null;
  headshotUrl?: string;
  headshot?: string;
  originTeamId?: string | number;
  teamId?: string | number;
  team?: string | number;
  teamAbbr?: string;
  tradeTo?: string | number | null;
  fa_year?: string | number | null;
  freeAgentYear?: string | number | null;
  contract?: {
    freeAgency?: {
      year?: string | number | null;
    } | null;
  } | null;
  bio?: {
    displayName?: string;
    display?: {
      team?: string;
    } | null;
  } | null;
}

export interface TradePreviewEntitlementLike {
  id?: string | number;
  entitlementId?: string | number;
  seasonYear?: string | number | null;
  round?: string | number | null;
  kind?: string;
  termsShort?: string | null;
  underlyingPickId?: string | number;
  originalTeam?: string | number;
  originTeamId?: string | number;
  fromTeamId?: string | number;
  toTeamId?: string | number | null;
}

export interface TradePreviewTeamLike {
  team?: TradePreviewTeamCoreLike | null;
  sends?: TradePreviewPlayerLike[] | null;
  entitlementsOut?: TradePreviewEntitlementLike[] | null;
}

export interface TradePreviewSummaryLike {
  teamName?: string;
  capDelta?: number;
}

export interface TradePreviewModalProps {
  swapProgram?: import('@/schemas/draftSwapProgram').DraftSwapProgram;
  simulationNotice?: string;
  open?: boolean;
  onClose?: () => void;
  teams?: TradePreviewTeamLike[];
  previewAuthority?: PreviewAuthorityLike | null;
  snapshotValidationDetails?: SnapshotValidationDetailsLike | null;
  yearKey?: YearKeyLike;
  /** The world's basketball date (YYYY-MM-DD); shown instead of today. */
  asOfDate?: string | null;
  /** True when the trade is allowed but the check raised warnings. */
  withWarnings?: boolean;
}

export interface TradeExportCaptureProps {
  swapProgram?: import('@/schemas/draftSwapProgram').DraftSwapProgram;
  simulationNotice?: string;
  teams?: TradePreviewTeamLike[];
  previewAuthority?: PreviewAuthorityLike | null;
  snapshotValidationDetails?: SnapshotValidationDetailsLike | null;
  yearKey?: YearKeyLike;
  label?: string;
  date?: ExportDateLike;
  asOfDate?: string | null;
  withWarnings?: boolean;
}

export interface IncomingTradeAssets {
  players: TradePreviewPlayerLike[];
  entitlements: TradePreviewEntitlementLike[];
}
