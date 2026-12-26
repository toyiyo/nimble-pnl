import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';

import { toReportDate } from '@/lib/reportDates';
import {
  fetchFinancialStatements,
  fetchGeneralLedgerPage,
  type GeneralLedgerQuery,
  type LedgerRpcClient,
} from '../../supabase/functions/_shared/accounting/ledgerReports';

/** The shared report functions use only rpc(). */
export const ledgerClient = supabase as unknown as LedgerRpcClient;

/**
 * All statements of a period, from one snapshot of the ledger. Each tab uses
 * the same query, so the tabs agree with each other.
 */
export function useFinancialStatements(restaurantId: string, dateFrom: Date, dateTo: Date) {
  const start = toReportDate(dateFrom);
  const end = toReportDate(dateTo);
  return useQuery({
    // Each hook that posts to the ledger invalidates 'balance-sheet'.
    queryKey: ['balance-sheet', restaurantId, start, end],
    queryFn: () => fetchFinancialStatements(ledgerClient, restaurantId, start, end),
    enabled: !!restaurantId,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
}

export const GENERAL_LEDGER_VIEW_SIZE = 50;

export function useGeneralLedgerPage(query: GeneralLedgerQuery, page: number) {
  return useQuery({
    queryKey: ['balance-sheet', 'general-ledger', query, page],
    queryFn: () => fetchGeneralLedgerPage(ledgerClient, query, page * GENERAL_LEDGER_VIEW_SIZE, GENERAL_LEDGER_VIEW_SIZE),
    staleTime: 30_000,
    placeholderData: keepPreviousData, // keep the table while the next page loads
  });
}
