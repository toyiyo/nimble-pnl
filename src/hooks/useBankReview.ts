import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';

export interface DuplicateLine {
  group_key: string;
  bank_transaction_id: string;
  bank_name: string;
  entry_date: string;
  amount: number;
  description: string;
  is_categorized: boolean;
  source: string | null;
}

/** Puts the lines of each group together. The order of the groups stays. */
export function groupDuplicateLines(lines: DuplicateLine[]): DuplicateLine[][] {
  const groups = new Map<string, DuplicateLine[]>();
  for (const line of lines) {
    const group = groups.get(line.group_key);
    if (group) group.push(line);
    else groups.set(line.group_key, [line]);
  }
  // The row limit of the query can cut the last group to one line.
  return Array.from(groups.values()).filter((group) => group.length > 1);
}

export function usePossibleDuplicates(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['possible-duplicates', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_possible_duplicate_bank_lines', {
        p_restaurant_id: restaurantId!,
      });
      if (error) throw error;
      return groupDuplicateLines((data ?? []) as DuplicateLine[]);
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

export function useBankReviewMutations() {
  const queryClient = useQueryClient();
  const onSettled = () => invalidateBankLedgerQueries(queryClient);

  const undoExclude = useMutation({
    mutationFn: async (transactionId: string) => {
      const { data, error } = await supabase.rpc('undo_exclude_bank_transaction', { p_transaction_id: transactionId });
      if (error) throw error;
      return (data as { action?: string } | null)?.action;
    },
    onSuccess: (action) => {
      if (action === 'joined') {
        toast.success('The transaction is the other side of a transfer', {
          description: 'The transfer is already in the books.',
        });
      } else if (action === 'needs_review') {
        toast.info('The transaction is in the review list', {
          description: 'It has no category now. Choose a category or record a transfer.',
        });
      } else {
        toast.success('The transaction is not excluded now');
      }
    },
    onError: (error: Error) => toast.error('The transaction is still excluded', { description: error.message }),
    onSettled,
  });

  const exclude = useMutation({
    mutationFn: async ({ transactionId, reason }: { transactionId: string; reason: string }) => {
      const { error } = await supabase.rpc('exclude_bank_transaction', {
        p_transaction_id: transactionId,
        p_reason: reason,
      });
      if (error) throw error;
    },
    onSuccess: (_, { transactionId }) =>
      toast.success('Transaction excluded', {
        duration: 10000,
        action: { label: 'Undo', onClick: () => undoExclude.mutate(transactionId) },
      }),
    onError: (error: Error) => toast.error('The transaction is not excluded', { description: error.message }),
    onSettled,
  });

  const dismissDuplicates = useMutation({
    mutationFn: async (transactionIds: string[]) => {
      const { error } = await supabase.rpc('dismiss_duplicate_bank_lines', { p_transaction_ids: transactionIds });
      if (error) throw error;
    },
    onError: (error: Error) => toast.error('The group did not change', { description: error.message }),
    onSettled,
  });

  return { exclude, undoExclude, dismissDuplicates };
}
