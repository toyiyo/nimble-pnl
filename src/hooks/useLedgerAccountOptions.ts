import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useChartOfAccounts } from '@/hooks/useChartOfAccounts';
import type { ChartAccount } from '@/hooks/useChartOfAccounts';

export type LedgerAccountOption = Pick<
  ChartAccount,
  'id' | 'account_code' | 'account_name' | 'account_type' | 'account_subtype'
>;

/** Accounts for the loan and asset forms, plus the account that the restaurant set for each job. */
export function useLedgerAccountOptions(restaurantId: string | undefined) {
  const { accounts, loading } = useChartOfAccounts(restaurantId ?? null);

  const { data: roles = [], isLoading: rolesLoading, error } = useQuery({
    queryKey: ['ledger-account-roles', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ledger_account_roles')
        .select('role, account_id')
        .eq('restaurant_id', restaurantId ?? '')
        .eq('qualifier', '');
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  return useMemo(
    () => ({
      accounts: accounts as LedgerAccountOption[],
      isLoading: loading || rolesLoading,
      error,
      accountForRole: (role: string) => roles.find((r) => r.role === role)?.account_id,
    }),
    [accounts, loading, roles, rolesLoading, error],
  );
}

export const isAccumulatedAccount = (account: LedgerAccountOption) =>
  account.account_subtype === 'accumulated_depreciation';
