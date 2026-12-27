import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';
import { runRepairParts, type RepairPart } from '@/lib/runRepairParts';

export type BankFeedReason =
  | 'closed_period' | 'reconciled' | 'transfer' | 'expense_match' | 'payroll' | 'loan' | 'asset'
  | 'deposit' | 'split' | 'entry_differs' | 'not_posted' | 'returned';

export interface BankFeedChange {
  bank_transaction_id: string;
  entry_date: string;
  description: string;
  bank_name: string;
  amount: number;
  new_amount: number;
  step: 'void' | 'amount' | 'returned';
  /** null: nothing stops the change now. */
  reason: BankFeedReason | null;
  /** The month, the state of the reconciliation, or an error text. */
  detail: string | null;
  can_accept: boolean;
}

export interface BankFeedRepairPreview {
  token: string;
  total: number;
  amount_count: number;
  void_count: number;
  status_count: number;
  review_count: number;
  rows: Array<{
    bank_transaction_id: string;
    entry_date: string;
    description: string;
    bank_name: string;
    amount: number;
    new_amount: number;
    result: 'amount' | 'void' | 'facts' | 'review';
  }>;
}

export interface OldPendingLines {
  connected_bank_id: string;
  bank_name: string;
  line_count: number;
}

export function useBankFeedChanges(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['bank-feed-changes', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_bank_feed_changes', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data as unknown as { total: number; rows: BankFeedChange[] };
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

/** Lines that are pending for more than 14 days. The lines of the owner repair do not count. */
export function useOldPendingLines(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['old-pending-bank-lines', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_old_pending_bank_lines', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return ((data ?? []) as OldPendingLines[]).filter((bank) => bank.line_count > 0);
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

export function useBankFeedRepairPreview(restaurantId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bank-feed-repair', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('preview_bank_feed_repair', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data as unknown as BankFeedRepairPreview;
    },
    enabled: !!restaurantId && enabled,
    // The token must match the books, so the preview is never old.
    staleTime: 0,
  });
}

export function useBankFeedMutations() {
  const queryClient = useQueryClient();
  const onSettled = () => invalidateBankLedgerQueries(queryClient);

  const accept = useMutation({
    mutationFn: async (transactionId: string) => {
      const { data, error } = await supabase.rpc('accept_bank_feed_change', { p_bank_transaction_id: transactionId });
      if (error) throw error;
      return data as { action: string; needs_category: boolean };
    },
    onSuccess: ({ action, needs_category }) => {
      if (needs_category) {
        toast.info('The transaction has the bank values', { description: 'It is in the review list. Give it a category.' });
      } else {
        toast.success(action === 'excluded' ? 'The transaction is out of your books' : 'The transaction has the bank values');
      }
    },
    onError: (error: Error) => toast.error('The transaction did not change', { description: error.message }),
    onSettled,
  });

  const undoDismiss = useMutation({
    mutationFn: async (transactionId: string) => {
      const { error } = await supabase.rpc('dismiss_bank_feed_change', { p_bank_transaction_id: transactionId, p_undo: true });
      if (error) throw error;
    },
    onError: (error: Error) => toast.error('The change is not in the list', { description: error.message }),
    onSettled,
  });

  const dismiss = useMutation({
    mutationFn: async (transactionId: string) => {
      const { error } = await supabase.rpc('dismiss_bank_feed_change', { p_bank_transaction_id: transactionId });
      if (error) throw error;
    },
    onSuccess: (_, transactionId) =>
      toast.success('The transaction stays as it is', {
        duration: 10000,
        action: { label: 'Undo', onClick: () => undoDismiss.mutate(transactionId) },
      }),
    onError: (error: Error) => toast.error('The list did not change', { description: error.message }),
    onSettled,
  });

  return { accept, dismiss };
}

export function useBankFeedRepair(restaurantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (previewToken: string) => {
      let sentToReview = 0;
      const moved = await runRepairParts(previewToken, async (token) => {
        const { data, error } = await supabase.rpc('apply_bank_feed_repair', {
          p_restaurant_id: restaurantId,
          p_preview_token: token,
          p_confirm: true,
        });
        if (error) throw error;
        const part = data as unknown as RepairPart & { sent_to_review: number };
        sentToReview += part.sent_to_review;
        return part;
      });
      return { changed: moved - sentToReview, sentToReview };
    },
    onError: (error: Error) => toast.error('The change is not complete', { description: error.message }),
    onSettled: () => invalidateBankLedgerQueries(queryClient),
  });
}
