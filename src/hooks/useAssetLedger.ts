import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useLedgerMutation } from '@/hooks/useLedgerMutation';
import { asPagedRows, fetchAllRows } from '@/utils/fetchAllRows';
import type { Database } from '@/integrations/supabase/types';

type Functions = Database['public']['Functions'];
export type AssetLedgerStatus = Functions['get_asset_ledger_status']['Returns'][number];
export type AccumulatedPurchase = Functions['get_accumulated_depreciation_purchases']['Returns'][number];

export type BankLine = Functions['search_bank_lines']['Returns'][number];

export interface BankLineSearch {
  direction: 'in' | 'out';
  search: string;
  /** The lines with this amount come first. */
  amount?: number;
  /** Also show lines that already have this account and no link. */
  accountId?: string;
}

/** Bank lines to link. The database searches all lines and returns 50. */
export function useBankLineSearch(restaurantId: string, { direction, search, amount, accountId }: BankLineSearch) {
  return useQuery({
    queryKey: ['bank-line-search', restaurantId, direction, search, amount, accountId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('search_bank_lines', {
        p_restaurant_id: restaurantId,
        p_direction: direction,
        p_search: search,
        p_amount: amount,
        p_account_id: accountId,
      });
      if (error) throw error;
      return data;
    },
    staleTime: 30000,
    placeholderData: keepPreviousData,
  });
}

export type DisposalWarning = Functions['get_asset_register']['Returns'][number];

/** Disposed assets that have no journal entry. A disposal posts no entry. */
export function useDisposalWarnings(restaurantId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['disposal-warnings', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc('get_asset_register', { p_restaurant_id: restaurantId ?? '' })
        .eq('needs_disposal_entry', true)
        .order('disposal_date');
      if (error) throw error;
      return data;
    },
    enabled: enabled && !!restaurantId,
    staleTime: 30000,
  });
}

/** The journal entries that credit the account of a disposed asset. */
export function useDisposalEntries(assetId: string) {
  return useQuery({
    queryKey: ['disposal-entries', assetId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_asset_disposal_entries', { p_asset_id: assetId });
      if (error) throw error;
      return data;
    },
    staleTime: 30000,
  });
}

/** Link the journal entry of a disposal. No entry id: the books never had this asset. */
export function useResolveDisposal() {
  return useLedgerMutation({
    run: async ({ assetId, entryId }: { assetId: string; entryId?: string }) => {
      const { error } = await supabase.rpc('resolve_asset_disposal', { p_asset_id: assetId, p_entry_id: entryId });
      if (error) throw error;
    },
    success: () => ({ title: 'Disposal complete' }),
  });
}

/** The part of each asset cost that has a purchase entry. */
export function useAssetLedgerStatus(restaurantId: string) {
  return useQuery({
    queryKey: ['asset-ledger-status', restaurantId],
    queryFn: async () => {
      const { rows } = await fetchAllRows<AssetLedgerStatus>((from, to) =>
        asPagedRows<AssetLedgerStatus>(
          supabase.rpc('get_asset_ledger_status', { p_restaurant_id: restaurantId })
            .order('purchase_date', { ascending: false }).order('asset_id').range(from, to),
        ));
      return rows;
    },
    staleTime: 30000,
  });
}

export function useAssetLedger(restaurantId: string) {
  const status = useAssetLedgerStatus(restaurantId);

  const wrongPurchases = useQuery({
    queryKey: ['accumulated-depreciation-purchases', restaurantId],
    queryFn: async () => {
      const { rows } = await fetchAllRows<AccumulatedPurchase>((from, to) =>
        asPagedRows<AccumulatedPurchase>(
          supabase.rpc('get_accumulated_depreciation_purchases', { p_restaurant_id: restaurantId })
            .order('transaction_date').order('transaction_id').order('split_id').range(from, to),
        ));
      return rows;
    },
    staleTime: 30000,
  });

  const recordPurchase = useLedgerMutation({
    run: async ({ transactionId, lines }: { transactionId: string; lines: { asset_id: string; amount: number }[] }) => {
      const { error } = await supabase.rpc('record_asset_purchase', { p_transaction_id: transactionId, p_lines: lines });
      if (error) throw error;
    },
    success: () => ({ title: 'Purchase posted to the asset account' }),
  });

  const moveToAccount = useLedgerMutation({
    run: async ({ transactionId, accountId }: { transactionId: string; accountId: string }) => {
      // The function writes p_description to the note of the line. Send the note back. If not, the function deletes it.
      const line = await supabase.from('bank_transactions').select('notes')
        .eq('restaurant_id', restaurantId).eq('id', transactionId).single();
      if (line.error) throw line.error;
      const { error } = await supabase.rpc('categorize_bank_transaction', {
        p_transaction_id: transactionId,
        p_category_id: accountId,
        p_description: line.data.notes ?? undefined,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Category corrected' }),
  });

  return {
    status: status.data ?? [],
    wrongPurchases: wrongPurchases.data ?? [],
    isLoading: status.isLoading || wrongPurchases.isLoading,
    error: status.error ?? wrongPurchases.error,
    recordPurchase,
    moveToAccount,
  };
}

export interface DepreciationBasis {
  assetId: string;
  inServiceDate: string | null;
  fromMonth: string | null;
  accumulated: number;
}

/** Set the start of depreciation of an asset that has no entry yet. */
export function useSetDepreciationBasis() {
  return useLedgerMutation({
    run: async ({ assetId, inServiceDate, fromMonth, accumulated }: DepreciationBasis) => {
      const { error } = await supabase.rpc('set_asset_depreciation_basis', {
        p_asset_id: assetId,
        // The function takes NULL for the first month of use. The generated type has no NULL.
        p_from_month: fromMonth as string,
        p_accumulated: accumulated,
        p_in_service_date: inServiceDate ?? undefined,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Start of depreciation saved' }),
  });
}
