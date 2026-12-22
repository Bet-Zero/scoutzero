// Owner-facing names for internal comparison field keys (BZE-209): the raw
// keys stay in the view-model contract, but never print on screen.
const UNAVAILABLE_FIELD_LABELS: Record<string, string> = {
  capTotalDelta: 'Cap totals',
  draftAssetDelta: 'Draft picks',
  seasonComparison: 'Season-to-season comparison',
  exceptionDelta: 'Exceptions',
};

export const formatUnavailableFieldLabel = (field: string) =>
  UNAVAILABLE_FIELD_LABELS[field] ??
  // Fallback: split camelCase into words instead of printing a variable name.
  field
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (char) => char.toUpperCase());

export const presentUnavailableReason = (reason: string) =>
  reason
    .replace(/committed events?/gi, 'saved moves')
    .replace(/current event stream/gi, 'saved moves')
    .replace(/event stream/gi, 'saved moves');
