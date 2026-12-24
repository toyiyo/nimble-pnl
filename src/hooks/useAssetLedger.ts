import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useLedgerMutation } from '@/hooks/useLedgerMutation';
import { asPagedRows, fetchAllRows } from '@/utils/fetchAllRows';
import type { Database } from '@/integrations/supabase/types';

type Functions = Database['public']['Functions'];
export type AssetLedgerStatus = Functions['get_asset_ledger_status']['Returns'][number];
export type AccumulatedPurchase = Functions['get_accumulated_depreciation_purchases']['Returns'][number];

export interface OpenBankLine {
  id: string;
  transaction_date: string;
  description: string;
  amount: number;
}

/** Bank lines with no category. "out" is money that left the bank. */
export function useOpenBankLines(restaurantId: string | undefined, direction: 'in' | 'out', enabled = true) {
  return useQuery({
    queryKey: ['open-bank-lines', restaurantId, direction],
    queryFn: async (): Promise<OpenBankLine[]> => {
      const { rows } = await fetchAllRows<OpenBankLine>((from, to) => {
        const query = supabase
          .from('bank_transactions')
          .select('id, transaction_date, description, amount')
          .eq('restaurant_id', restaurantId ?? '')
          .eq('is_categorized', false)
          .eq('is_transfer', false)
          .is('excluded_reason', null)
          .order('transaction_date', { ascending: false })
          .order('id')
          .range(from, to);
        return asPagedRows<OpenBankLine>(direction === 'out' ? query.lt('amount', 0) : query.gt('amount', 0));
      });
      return rows;
    },
    enabled: enabled && !!restaurantId,
    staleTime: 30000,
  });
}

export function useAssetLedger(restaurantId: string | undefined) {
  const status = useQuery({
    queryKey: ['asset-ledger-status', restaurantId],
    queryFn: async () => {
      const { rows } = await fetchAllRows<AssetLedgerStatus>((from, to) =>
        asPagedRows<AssetLedgerStatus>(
          supabase.rpc('get_asset_ledger_status', { p_restaurant_id: restaurantId ?? '' })
            .order('purchase_date', { ascending: false }).order('asset_id').range(from, to),
        ));
      return rows;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  const wrongPurchases = useQuery({
    queryKey: ['accumulated-depreciation-purchases', restaurantId],
    queryFn: async () => {
      const { rows } = await fetchAllRows<AccumulatedPurchase>((from, to) =>
        asPagedRows<AccumulatedPurchase>(
          supabase.rpc('get_accumulated_depreciation_purchases', { p_restaurant_id: restaurantId ?? '' })
            .order('transaction_date').order('transaction_id').order('split_id').range(from, to),
        ));
      return rows;
    },
    enabled: !!restaurantId,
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
      // The function writes p_description to the note of the line. Send the note back, or it is lost.
      const line = await supabase.from('bank_transactions').select('notes').eq('id', transactionId).single();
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
