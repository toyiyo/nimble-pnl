import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';

// The SQL functions calculate each total from the ledger. The browser only
// shows them. See docs/accounting/packages/06-reconcile-close.md.

export interface ReconciliationLine {
  line_id: string;
  entry_id: string;
  entry_date: string;
  description: string | null;
  reference_type: string | null;
  amount: number;
  /** `released` is a line of an undone reconciliation. */
  state: 'cleared' | 'uncleared' | 'released';
}

export interface ReconciliationTotals {
  start_balance: number;
  end_balance: number;
  ledger_balance: number;
  cleared_total: number;
  uncleared_total: number;
  /** Not zero when an earlier reconciled line changed. */
  start_change: number;
  difference: number;
}

export interface ReconciliationDetail extends ReconciliationTotals {
  id: string;
  status: 'in_progress' | 'completed' | 'undone';
  account_id: string;
  account_name: string;
  is_card: boolean;
  statement_date: string;
  interest_amount: number;
  fee_amount: number;
  completed_at: string | null;
  completed_by_name: string | null;
  undone_at: string | null;
  undo_reason: string | null;
  adjustment_count: number;
  lines: ReconciliationLine[];
}

export type BankPostingRole = 'bank_interest_income' | 'bank_fees';

const KEYS = ['reconciliation-accounts', 'reconciliation-reports', 'reconciliation-changes', 'old-reconciled-marks', 'close-checklist', 'close-months'];
const fresh = { staleTime: 30_000, refetchOnWindowFocus: true } as const;

export function useReconciliationAccounts(restaurantId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['reconciliation-accounts', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_reconciliation_accounts', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId && enabled,
    ...fresh,
  });
}
export type ReconciliationAccount = NonNullable<ReturnType<typeof useReconciliationAccounts>['data']>[number];

export function useReconciliation(id: string | null) {
  return useQuery({
    queryKey: ['reconciliation', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_bank_reconciliation', { p_reconciliation_id: id! });
      if (error) throw error;
      return data as unknown as ReconciliationDetail;
    },
    enabled: !!id,
    ...fresh,
  });
}

/** The saved reports, the latest first. */
export function useReconciliationReports(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['reconciliation-reports', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('bank_reconciliations')
        .select('id, account_id, statement_date, end_balance, status, completed_at, undo_reason, account:chart_of_accounts(account_name)')
        .eq('restaurant_id', restaurantId!)
        .neq('status', 'in_progress')
        .order('statement_date', { ascending: false })
        .order('completed_at', { ascending: false })
        .limit(99);
      if (error) throw error;
      return data.map(({ account, ...row }) => ({ ...row, account_name: account?.account_name ?? '' }));
    },
    enabled: !!restaurantId,
    ...fresh,
  });
}

export function useReconciliationChanges(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['reconciliation-changes', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_reconciliation_changes', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    ...fresh,
  });
}

/** Bank lines with an old reconciled flag and no saved report. Only an owner can read them. */
export function useOldReconciledMarks(restaurantId: string | undefined, isOwner: boolean) {
  return useQuery({
    queryKey: ['old-reconciled-marks', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_old_reconciled_marks', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId && isOwner,
    ...fresh,
  });
}

/** The accounts for typed interest and fees. A missing key means "not set". */
export function useBankPostingRoles(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['bank-posting-roles', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ledger_account_roles')
        .select('role, account_id')
        .eq('restaurant_id', restaurantId!)
        .eq('qualifier', '')
        .in('role', ['bank_interest_income', 'bank_fees']);
      if (error) throw error;
      return Object.fromEntries(data.map((r) => [r.role, r.account_id])) as Partial<Record<BankPostingRole, string>>;
    },
    enabled: !!restaurantId,
    ...fresh,
  });
}

export function useReconciliationMutations(restaurantId: string | undefined) {
  const queryClient = useQueryClient();
  // A mark can stop a change from the bank.
  const refreshBankFeed = () => { void queryClient.invalidateQueries({ queryKey: ['bank-feed-changes', restaurantId] }); };
  const refresh = (id?: string) => {
    KEYS.forEach((key) => queryClient.invalidateQueries({ queryKey: [key, restaurantId] }));
    refreshBankFeed();
    return id ? queryClient.invalidateQueries({ queryKey: ['reconciliation', id] }) : undefined;
  };
  const onError = (error: Error) => { toast.error(error.message); };

  const start = useMutation({
    mutationFn: async (v: { bankId: string; accountId: string; statementDate: string; endBalance: number; interest: number; fee: number }) => {
      const { data, error } = await supabase.rpc('start_bank_reconciliation', {
        // An account with a deleted bank row has no bank id, so the server uses the account.
        p_connected_bank_id: v.bankId, p_account_id: v.accountId, p_statement_date: v.statementDate,
        p_end_balance: v.endBalance, p_interest: v.interest, p_fee: v.fee,
      });
      if (error) throw error;
      return data;
    },
    // Wait for the new lines. The next step shows them.
    onSuccess: (id) => refresh(id),
    onError,
  });

  const setCleared = useMutation({
    mutationFn: async (v: { id: string; lineIds: string[]; cleared: boolean }) => {
      const { data, error } = await supabase.rpc('set_reconciliation_lines_cleared', {
        p_reconciliation_id: v.id, p_line_ids: v.lineIds, p_cleared: v.cleared,
      });
      if (error) throw error;
      return data as unknown as ReconciliationTotals;
    },
    // An older load must not replace the new totals.
    onMutate: ({ id }) => queryClient.cancelQueries({ queryKey: ['reconciliation', id] }),
    // The reply has the new totals, so a long list does not load again.
    onSuccess: (totals, { id, lineIds, cleared }) => {
      const changed = new Set(lineIds);
      queryClient.setQueryData<ReconciliationDetail>(['reconciliation', id], (old) => old && {
        ...old, ...totals,
        lines: old.lines.map((l) => (changed.has(l.line_id) ? { ...l, state: cleared ? 'cleared' : 'uncleared' } : l)),
      });
      refreshBankFeed();
    },
    onError: (error: Error, { id }) => {
      onError(error);
      void queryClient.invalidateQueries({ queryKey: ['reconciliation', id] });
    },
  });

  const finish = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc('finish_bank_reconciliation', { p_reconciliation_id: id });
      if (error) throw error;
    },
    onSuccess: (_, id) => {
      void refresh(id);
      // The finish posts the interest and the fee, and marks the bank rows.
      void queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['pending-outflow-matches'] });
      void queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
    },
    // The ledger can change during the work, so load the new difference.
    onError: (error: Error, id) => { onError(error); void refresh(id); },
  });

  const cancel = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc('cancel_bank_reconciliation', { p_reconciliation_id: id });
      if (error) throw error;
    },
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: ['reconciliation', id] });
      void refresh();
    },
    onError,
  });

  const undo = useMutation({
    mutationFn: async (v: { id: string; reason: string }) => {
      const { error } = await supabase.rpc('undo_bank_reconciliation', { p_reconciliation_id: v.id, p_reason: v.reason });
      if (error) throw error;
    },
    onSuccess: (_, { id }) => {
      toast.success('The reconciliation is undone');
      void refresh(id);
      void queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['pending-outflow-matches'] });
      void queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
    },
    onError,
  });

  const setPostingRole = useMutation({
    mutationFn: async (v: { role: BankPostingRole; accountId: string }) => {
      const { error } = await supabase.from('ledger_account_roles').upsert(
        { restaurant_id: restaurantId!, role: v.role, qualifier: '', account_id: v.accountId },
        { onConflict: 'restaurant_id,role,qualifier' },
      );
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['bank-posting-roles', restaurantId] }),
    onError,
  });

  const clearOldMarks = useMutation({
    mutationFn: async (previewToken: string) => {
      const { error } = await supabase.rpc('clear_old_reconciled_marks', {
        p_restaurant_id: restaurantId!, p_preview_token: previewToken, p_confirm: true,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success('The old marks are cleared');
      void queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['pending-outflow-matches'] });
    },
    onError,
    // An error can mean that the list changed after the preview.
    onSettled: () => refresh(),
  });

  return { start, setCleared, finish, cancel, undo, setPostingRole, clearOldMarks };
}
