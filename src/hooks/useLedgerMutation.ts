import { useMutation, useQueryClient } from '@tanstack/react-query';

import { useToast } from '@/hooks/use-toast';

import type { QueryClient } from '@tanstack/react-query';

// Each posting function can change the loan, the equipment list, the bank line and the reports.
const LEDGER_QUERY_KEYS = [
  'loans', 'loan-payment-candidates', 'loan-activity', 'monthly-entry-summary', 'monthly-entries', 'assets-due-count',
  'amortization-schedules', 'monthly-entry-settings', 'assets', 'asset-ledger-status',
  'accumulated-depreciation-purchases', 'asset-depreciation-history', 'bank-line-search', 'bank-transactions', 'bank-feed-changes',
  'accounting-setup', 'accounting-attention',
  'disposal-warnings', 'disposal-entries', 'chart-of-accounts', 'journal-entries', 'balance-sheet', 'income-statement', 'trial-balance',
] as const;

/** Mark each ledger query as old. It does not wait: a slow list must not keep a dialog open. */
export function invalidateLedgerQueries(queryClient: QueryClient): void {
  for (const key of LEDGER_QUERY_KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
}

interface LedgerMutationOptions<TInput, TResult> {
  run: (input: TInput) => Promise<TResult>;
  success: (result: TResult) => { title: string; description?: string };
}

/** A write that goes through a posting function. The database message says why a write failed. */
export function useLedgerMutation<TInput, TResult>({ run, success }: LedgerMutationOptions<TInput, TResult>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation<TResult, Error, TInput>({
    mutationFn: run,
    onSuccess: (result) => {
      toast(success(result));
      invalidateLedgerQueries(queryClient);
    },
    onError: (error) => {
      toast({ title: 'The change was not saved', description: error.message, variant: 'destructive' });
    },
  });
}
