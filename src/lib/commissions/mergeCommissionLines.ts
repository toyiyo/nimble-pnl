import type { CommissionLinesResult } from '@/hooks/useCommissions';

/**
 * One `get_commission_lines` result from the results of its 93-day windows
 * (D7: split a long range and merge).
 *
 * - `enabled` is true when one window says so.
 * - `toast_connected` is true when one window says so.
 * - The Focus flags do not depend on the dates, so the first window gives them.
 * - The lines are joined in window order, and the totals are added.
 */
export function mergeCommissionLinesResults(results: readonly CommissionLinesResult[]): CommissionLinesResult {
  const [first] = results;
  const merged: CommissionLinesResult = {
    enabled: false,
    focus_connected: first?.focus_connected ?? false,
    focus_item_feed: first?.focus_item_feed ?? false,
    toast_connected: false,
    lines: [],
    totals: { paid_cents: 0, unmatched_cents: 0, excluded_cents: 0, unknown_login_cents: 0 },
  };
  for (const result of results) {
    if (result.enabled) merged.enabled = true;
    if (result.toast_connected) merged.toast_connected = true;
    // A loop, not push(...lines): a very large window can pass the argument limit.
    for (const line of result.lines) merged.lines.push(line);
    merged.totals.paid_cents += result.totals.paid_cents;
    merged.totals.unmatched_cents += result.totals.unmatched_cents;
    merged.totals.excluded_cents += result.totals.excluded_cents;
    merged.totals.unknown_login_cents += result.totals.unknown_login_cents;
  }
  return merged;
}
