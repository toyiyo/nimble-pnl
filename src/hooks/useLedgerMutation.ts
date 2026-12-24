import { useMutation, useQueryClient } from '@tanstack/react-query';

import { useToast } from '@/hooks/use-toast';

// Each posting function can change the loan, the equipment list and the bank line.
const LEDGER_QUERY_KEYS = [
  'loans', 'loan-payment-candidates', 'loan-activity', 'monthly-entries', 'amortization-schedules',
  'monthly-entry-settings', 'assets', 'asset-ledger-status', 'accumulated-depreciation-purchases',
  'asset-depreciation-history', 'open-bank-lines', 'bank-transactions', 'chart-of-accounts', 'journal-entries',
] as const;

interface LedgerMutationOptions<TInput, TResult> {
  run: (input: TInput) => Promise<TResult>;
  /** Text of the success message. Return null for no message. */
  success: (result: TResult) => { title: string; description?: string } | null;
}

/** A write that goes through a posting function. The database message says why a write failed. */
export function useLedgerMutation<TInput, TResult>({ run, success }: LedgerMutationOptions<TInput, TResult>) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation<TResult, Error, TInput>({
    mutationFn: run,
    onSuccess: async (result) => {
      const message = success(result);
      if (message) toast(message);
      await Promise.all(LEDGER_QUERY_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
    onError: (error) => {
      toast({ title: 'The entry was not posted', description: error.message, variant: 'destructive' });
    },
  });
}
