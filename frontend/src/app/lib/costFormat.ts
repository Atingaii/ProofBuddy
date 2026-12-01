export function formatOptionalCostUsd(
  cost: unknown,
  costKnown: boolean | undefined,
  decimals = 2,
): string {
  const parsed =
    typeof cost === 'number'
      ? cost
      : typeof cost === 'string' && cost.trim() !== ''
        ? Number(cost)
        : NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return '—';
  const known = costKnown === true;
  if (!known && parsed === 0) return '—';
  return `$${parsed.toFixed(decimals)}${known ? '' : '*'}`;
}
