import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import type { NormalizedPayroll, PayrollDepartment, RunType } from '@/lib/payrollImport/types';

export type PayableKind = 'net_pay' | 'taxes' | 'deductions';

export interface PayrollImportRow {
  id: string;
  run_type: RunType;
  period_start: string;
  period_end: string;
  check_date: string;
  revision: number;
  departments: PayrollDepartment[];
  net_pay: number;
  taxes: number;
  deductions: number;
  net_pay_open: number;
  taxes_open: number;
  deductions_open: number;
  matches: { bank_transaction_id: string; kind: PayableKind; amount: number; entry_date: string }[];
}

export interface PayrollImportResult {
  action: 'new' | 'posted' | 'unchanged' | 'needs_confirm' | 'replaced';
  import_id: string | null;
  revision: number;
  changes: { department: string; field: string; old: number; new: number }[];
  totals?: Record<PayableKind, number>;
  lines?: { account_code: string; account_name: string; description: string; debit: number; credit: number }[];
}

export interface WithdrawalSuggestion {
  bank_transaction_id: string;
  entry_day: string;
  description: string;
  amount: number;
  kinds: PayableKind[] | null;
}

export interface AccrualDepartment {
  department: string;
  wages: number;
  employer_taxes: number;
}

export interface PayrollAccrual {
  month_end: string;
  reversal_date: string;
  basis: 'none' | 'stale' | 'estimate';
  last_period_end: string | null;
  days_after_last_payroll: number;
  departments: AccrualDepartment[];
  total: number;
  posted: boolean;
  posted_total: number | null;
}

// The generated Supabase types do not have these functions yet. The
// integration owner generates them after the merge.
type Rpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: Error | null }>;

async function callRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as Rpc).call(supabase, name, args);
  if (error) throw error;
  return data as T;
}

const rootKey = (restaurantId: string | null) => ['payroll-ledger', restaurantId] as const;
const QUERY_OPTIONS = { staleTime: 30000, refetchOnWindowFocus: true } as const;

export function usePayrollImports(restaurantId: string | null) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'imports'],
    queryFn: () => callRpc<PayrollImportRow[]>('get_payroll_imports', { p_restaurant_id: restaurantId }),
    enabled: Boolean(restaurantId),
    ...QUERY_OPTIONS,
  });
}

export function usePayrollWithdrawals(restaurantId: string | null, importId: string | null) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'withdrawals', importId],
    queryFn: () => callRpc<WithdrawalSuggestion[]>('suggest_payroll_withdrawals', { p_import_id: importId }),
    enabled: Boolean(restaurantId && importId),
    ...QUERY_OPTIONS,
  });
}

/** `month` is any day of the month, as `YYYY-MM-DD`. */
export function usePayrollAccrual(restaurantId: string | null, month: string) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'accrual', month],
    queryFn: () => callRpc<PayrollAccrual>('get_payroll_accrual', { p_restaurant_id: restaurantId, p_month: month }),
    enabled: Boolean(restaurantId && month),
    ...QUERY_OPTIONS,
  });
}

function useLedgerMutation<TInput, TResult>(
  restaurantId: string | null,
  run: (input: TInput) => Promise<TResult>,
  isWrite: (input: TInput) => boolean = () => true,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (_result, input) => {
      if (!isWrite(input)) return;
      queryClient.invalidateQueries({ queryKey: rootKey(restaurantId) });
      queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
    },
  });
}

/** Send department totals only. The file and its name stay in the browser. */
export function useImportPayroll(restaurantId: string | null) {
  return useLedgerMutation(
    restaurantId,
    (input: { payroll: NormalizedPayroll; expectedRevision?: number; dryRun?: boolean }) =>
      callRpc<PayrollImportResult>('import_payroll', {
        p_restaurant_id: restaurantId,
        p_payroll: input.payroll,
        p_expected_revision: input.expectedRevision ?? null,
        p_dry_run: input.dryRun ?? false,
      }),
    (input) => !input.dryRun,
  );
}

export function useReversePayrollImport(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: { importId: string; reason: string }) =>
    callRpc<string>('reverse_payroll_import', { p_import_id: input.importId, p_reason: input.reason }));
}

export function useSetupPayrollAccounts(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, () =>
    callRpc<number>('setup_payroll_accounts', { p_restaurant_id: restaurantId }));
}

export function useMatchPayrollWithdrawal(restaurantId: string | null) {
  return useLedgerMutation(
    restaurantId,
    (input: {
      bankTransactionId: string;
      allocations: { payroll_import_id: string; kind: PayableKind; amount: number }[];
    }) =>
      callRpc<unknown>('match_payroll_bank_transaction', {
        p_bank_transaction_id: input.bankTransactionId,
        p_allocations: input.allocations,
      }),
  );
}

export function useUnmatchPayrollWithdrawal(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: { bankTransactionId: string; reason: string }) =>
    callRpc<unknown>('unmatch_payroll_bank_transaction', {
      p_bank_transaction_id: input.bankTransactionId,
      p_reason: input.reason,
    }));
}

export function usePostPayrollAccrual(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: { month: string; departments: AccrualDepartment[] }) =>
    callRpc<{ action: string }>('post_payroll_accrual', {
      p_restaurant_id: restaurantId,
      p_month: input.month,
      p_departments: input.departments,
    }));
}

export function useReversePayrollAccrual(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: { month: string; reason: string }) =>
    callRpc<number>('reverse_payroll_accrual', {
      p_restaurant_id: restaurantId,
      p_month: input.month,
      p_reason: input.reason,
    }));
}
