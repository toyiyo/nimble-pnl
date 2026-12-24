import { useCallback, useMemo } from 'react';

import { useMarketplaceTrades } from '@/hooks/useShiftTrades';
import { useShiftProtection } from '@/hooks/useShiftProtection';
import { usePermissions } from '@/hooks/usePermissions';
import { useNowTick } from '@/hooks/useNowTick';
import { soonestTradeIds, useTradePickupFindings } from '@/hooks/useTradePickupFindings';

import type { ClaimableTrade } from '@/lib/claimableTrades';

import { selectClaimableTrades } from '@/lib/claimableTrades';

const EMPTY: ClaimableTrade[] = [];

/**
 * Open trades that this employee can accept now.
 *
 * The queries stay off until both ids are known, so a user without an
 * employee row sends no request. The hook reports `loading: true` and
 * `count: 0` until the employee, the protection settings and the
 * permissions are all known. A count from half the data can show a trade
 * that the accept RPC refuses. The server pickup findings also count: a
 * trade with a block finding is not claimable.
 *
 * Pass `nowMs` when the caller has its own clock. The hook then starts no
 * interval of its own.
 */
export function useClaimableTrades(
  restaurantId: string | null,
  employeeId: string | null,
  nowMs?: number,
) {
  const enabled = !!restaurantId && !!employeeId;
  const { trades, loading, error, refetch } = useMarketplaceTrades(restaurantId, employeeId, { enabled });
  const {
    protection,
    hasData: hasProtection,
    isLoading: protectionLoading,
    error: protectionError,
  } = useShiftProtection(enabled ? restaurantId : null);
  const tradeIds = useMemo(() => soonestTradeIds(trades), [trades]);
  const {
    findings,
    hasData: hasFindings,
    isLoading: findingsLoading,
    error: findingsError,
    refetch: refetchFindings,
  } = useTradePickupFindings(enabled ? restaurantId : null, employeeId, tradeIds);
  const { hasCapability, isResolved } = usePermissions();
  const isExemptFromBlock = isResolved && hasCapability('edit:scheduling');

  // On a read error with no cached settings, fail closed: show no trades.
  // The server can enforce block mode, so the defaults (mode 'off') could
  // show trades that the accept RPC refuses. When a background refetch
  // fails, the cached settings are still correct, so use them.
  const protectionFailed = enabled && !!protectionError && !hasProtection;
  // The same rule for the findings: with no cached findings, a block
  // finding could be missed, so show no trades.
  const findingsFailed = enabled && !!findingsError && !hasFindings;
  const failed = protectionFailed || findingsFailed;

  // The tick moves "now" forward, so a trade leaves the list when its shift
  // starts, even when the query data does not change.
  const ownNowMs = useNowTick(60_000, { enabled: nowMs === undefined });
  const effectiveNowMs = nowMs ?? ownNowMs;

  const isLoading =
    !failed && (!enabled || loading || protectionLoading || findingsLoading || !isResolved);

  const claimable = useMemo(() => {
    if (failed || isLoading || !employeeId) return EMPTY;
    return selectClaimableTrades(trades, {
      employeeId,
      now: new Date(effectiveNowMs),
      protection,
      isExemptFromBlock,
      findings,
    });
  }, [failed, isLoading, trades, effectiveNowMs, protection, isExemptFromBlock, employeeId, findings]);

  // The retry also sends the findings request again after a findings error.
  // With the same trade ids, the findings query key does not change, so a
  // marketplace refetch alone does not retry the findings.
  const retry = useCallback(() => {
    if (findingsError) void refetchFindings();
    return refetch();
  }, [findingsError, refetchFindings, refetch]);

  // A fail-closed source error wins over the marketplace error.
  const failedError = (protectionFailed && protectionError) || (findingsFailed && findingsError) || null;

  return {
    trades: claimable,
    count: claimable.length,
    loading: isLoading,
    error: failedError ?? (enabled ? error : null),
    refetch: retry,
  };
}
