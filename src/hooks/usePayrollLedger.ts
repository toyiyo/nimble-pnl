import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import type { PayrollProvider, ProviderChoice } from '@/lib/payrollImport/providers';
import type { NormalizedPayroll, RunType } from '@/lib/payrollImport/types';

export const PAYABLE_KINDS = ['net_pay', 'paper_checks', 'taxes', 'deductions'] as const;
export type PayableKind = (typeof PAYABLE_KINDS)[number];
/** A bank line can also hold the fee of the provider. The fee is a cost, not an amount of the payroll. */
export type MatchKind = PayableKind | 'fees';

export interface PayrollImportRow {
  id: string;
  provider: PayrollProvider;
  provider_name: string | null;
  run_type: RunType;
  period_start: string;
  period_end: string;
  check_date: string;
  net_pay: number;
  paper_checks: number;
  taxes: number;
  deductions: number;
  net_pay_open: number;
  paper_checks_open: number;
  taxes_open: number;
  deductions_open: number;
  matches: { bank_transaction_id: string; kind: MatchKind; amount: number; entry_date: string }[];
}

export interface PayrollImportResult {
  action: 'new' | 'posted' | 'unchanged' | 'needs_confirm' | 'replaced' | 'nothing_to_post' | 'needs_choice';
  import_id: string | null;
  revision: number;
  changes: { department: string | null; field: string; old: number | string; new: number | string }[];
  /** A posted payroll has the same period and this different check date. */
  similar_check_date?: string | null;
  /** No id proves that the payroll in the books is this one. It is off-cycle, or it has a different provider. */
  can_be_second?: boolean;
  /** The months (`YYYY-MM`) with a month end decision that is now out of date. */
  outdated_months?: string[];
  totals?: Record<PayableKind, number>;
  lines?: { account_code: string; account_name: string; description: string; debit: number; credit: number }[];
}

export interface WithdrawalSuggestion {
  bank_transaction_id: string;
  entry_day: string;
  description: string;
  amount: number;
  /** The provider pays back a payroll that is now lower. */
  is_deposit: boolean;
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
  uses_daily_cost: boolean;
  departments: AccrualDepartment[];
  total: number;
  nothing_owed: boolean;
  /** The estimate changed after the entry, or after the record that nothing is owed. */
  is_outdated: boolean;
  outdated_months: string[];
  posted: boolean;
  posted_total: number | null;
  posted_departments: AccrualDepartment[];
}

export interface PayrollDepartmentRow {
  name: string;
  is_private: boolean;
  wages_account_id: string | null;
}

export interface OldPayrollLine {
  bank_transaction_id: string;
  entry_date: string;
  description: string;
  amount: number;
  account_name: string;
  line_kind: 'net_pay' | 'taxes' | null;
  total_count: number;
  total_amount: number;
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
/** "Show older" keeps the list on the screen. A different restaurant does not. */
const keepPreviousRestaurant = (restaurantId: string | null) =>
  <T,>(previous: T | undefined, query: { queryKey: readonly unknown[] } | undefined) =>
    query?.queryKey[1] === restaurantId ? previous : undefined;

/** Each write posts or reverses an entry. These queries read the entries or the bank lines. */
const STALE_AFTER_WRITE = [
  'bank-transactions', 'bank-transactions-split', 'bank-transaction-splits', 'bank-feed-changes', 'chart-of-accounts', 'journal-entries',
  'income-statement', 'balance-sheet', 'trial-balance', 'cash-flow',
] as const;

const QUERY_OPTIONS = { staleTime: 30000, refetchOnWindowFocus: true } as const;

export function usePayrollImports(restaurantId: string | null, limit = 50) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'imports', limit],
    queryFn: () =>
      callRpc<PayrollImportRow[]>('get_payroll_imports', { p_restaurant_id: restaurantId, p_limit: limit }),
    enabled: Boolean(restaurantId),
    placeholderData: keepPreviousRestaurant(restaurantId),
    ...QUERY_OPTIONS,
  });
}

/** The list of departments that a payroll can use. */
export function usePayrollDepartments(restaurantId: string | null) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'departments'],
    queryFn: () => callRpc<PayrollDepartmentRow[]>('get_payroll_departments', { p_restaurant_id: restaurantId }),
    enabled: Boolean(restaurantId),
    ...QUERY_OPTIONS,
  });
}

/** Read-only. The bank lines that went to a cost account before the payroll import. */
export function useOldPayrollLines(restaurantId: string | null) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'old-lines'],
    queryFn: () => callRpc<OldPayrollLine[]>('report_old_payroll_lines', { p_restaurant_id: restaurantId }),
    enabled: Boolean(restaurantId),
    ...QUERY_OPTIONS,
  });
}

/** The provider of the last import, or null. The import form starts with it. */
export function useLastPayrollProvider(restaurantId: string | null) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'last-provider'],
    queryFn: async () =>
      (await callRpc<ProviderChoice[]>('get_last_payroll_provider', { p_restaurant_id: restaurantId }))[0] ?? null,
    enabled: Boolean(restaurantId),
    ...QUERY_OPTIONS,
  });
}

/** `showAll` adds each free bank line near the check date. */
export function usePayrollWithdrawals(restaurantId: string | null, importId: string | null, showAll = false) {
  return useQuery({
    queryKey: [...rootKey(restaurantId), 'withdrawals', importId, showAll],
    queryFn: () => callRpc<WithdrawalSuggestion[]>('suggest_payroll_withdrawals',
      { p_import_id: importId, ...(showAll ? { p_show_all: true } : {}) }),
    enabled: Boolean(restaurantId && importId),
    // "Show all" keeps the short list on the screen until the full list arrives.
    placeholderData: (previous: WithdrawalSuggestion[] | undefined, query) =>
      (query?.queryKey[1] === restaurantId && query?.queryKey[3] === importId ? previous : undefined),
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
      void queryClient.invalidateQueries({ queryKey: rootKey(restaurantId) });
      for (const key of STALE_AFTER_WRITE) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
}

/** Send totals only. The file and its name stay in the browser. */
export function useImportPayroll(restaurantId: string | null) {
  return useLedgerMutation(
    restaurantId,
    (input: { payroll: NormalizedPayroll; expectedRevision?: number; dryRun?: boolean; newImportId?: string }) =>
      callRpc<PayrollImportResult>('import_payroll', {
        p_restaurant_id: restaurantId,
        p_payroll: input.payroll,
        p_expected_revision: input.expectedRevision ?? null,
        p_dry_run: input.dryRun ?? false,
        p_new_import_id: input.newImportId ?? null,
      }),
    (input) => !input.dryRun,
  );
}

export function useReversePayrollImport(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: { importId: string; reason: string; date?: string }) =>
    callRpc<string>('reverse_payroll_import', {
      p_import_id: input.importId,
      p_reason: input.reason,
      p_reversal_date: input.date ?? null,
    }));
}

export function useSetupPayrollAccounts(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, () =>
    callRpc<number>('setup_payroll_accounts', { p_restaurant_id: restaurantId }));
}

export function useSavePayrollDepartment(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: PayrollDepartmentRow) =>
    callRpc<string>('save_payroll_department', {
      p_restaurant_id: restaurantId,
      p_name: input.name,
      p_wages_account_id: input.wages_account_id,
      p_is_private: input.is_private,
    }));
}

export function useDeletePayrollDepartment(restaurantId: string | null) {
  return useLedgerMutation(restaurantId, (input: { name: string }) =>
    callRpc<unknown>('delete_payroll_department', { p_restaurant_id: restaurantId, p_name: input.name }));
}

export function useMatchPayrollWithdrawal(restaurantId: string | null) {
  return useLedgerMutation(
    restaurantId,
    (input: {
      bankTransactionId: string;
      allocations: { payroll_import_id: string; kind: MatchKind; amount: number }[];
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
  return useLedgerMutation(restaurantId, (input: {
    month: string;
    departments: AccrualDepartment[];
    /** The estimate on the screen. The server compares it with later estimates. */
    estimate: AccrualDepartment[];
  }) =>
    callRpc<{ action: string }>('post_payroll_accrual', {
      p_restaurant_id: restaurantId,
      p_month: input.month,
      p_departments: input.departments,
      p_estimate: input.estimate,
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
