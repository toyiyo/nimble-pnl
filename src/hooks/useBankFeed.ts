import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';
import { runRepairParts, type RepairPart } from '@/lib/runRepairParts';

export type BankFeedReason =
  | 'closed_period' | 'reconciled' | 'transfer' | 'expense_match' | 'payroll' | 'loan' | 'asset'
  | 'deposit' | 'split' | 'entry_differs' | 'not_posted' | 'returned'
  | 'no_copy' | 'other_line' | 'copy_ready' | 'copy_choice' | 'copy_in_use';

export interface BankFeedChange {
  bank_transaction_id: string;
  entry_date: string;
  description: string;
  bank_name: string;
  amount: number;
  new_amount: number;
  new_status: Database['public']['Enums']['transaction_status_enum'];
  step: 'void' | 'amount' | 'returned';
  /** null: nothing stops the change now. */
  reason: BankFeedReason | null;
  /** The month, the state of the reconciliation, the date and text of the other line, or an error text. */
  detail: string | null;
  can_accept: boolean;
  /** The version of the split that the user sees. null: no split. */
  split_key: string | null;
  /** The good copies that can take the place of a canceled line. */
  copies: Array<{ id: string; entry_date: string; description: string }>;
}

export interface BankFeedRepairPreview {
  token: string;
  total: number;
  swap_count: number;
  amount_count: number;
  status_count: number;
  review_count: number;
  rows: Array<{
    bank_transaction_id: string;
    entry_date: string;
    description: string;
    bank_name: string;
    amount: number;
    new_amount: number;
    result: 'swap' | 'amount' | 'facts' | 'review';
    /** The good copy of a swap. */
    copy_date: string | null;
    copy_description: string | null;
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

/** Lines that are pending for more than 14 days. A line with a change from the bank does not count. */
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
      const { data, error } = await supabase.rpc('preview_bank_feed_repair', { p_restaurant_id: restaurantId!, p_row_limit: 50 });
      if (error) throw error;
      return data as unknown as BankFeedRepairPreview;
    },
    enabled: !!restaurantId && enabled,
    // The dialog reads it again when it opens. The database refuses an old token.
    staleTime: 30000,
    refetchOnWindowFocus: false,
  });
}

/** The database refuses the action when the bank changed the transaction after the screen showed it. */
const seenChange = (change: BankFeedChange) => ({
  p_bank_transaction_id: change.bank_transaction_id,
  p_new_status: change.new_status,
  p_new_amount: change.new_amount,
});

export function useBankFeedMutations() {
  const queryClient = useQueryClient();
  // "Keep as is" does not change the books, so only the list is old.
  const refreshList = () => void queryClient.invalidateQueries({ queryKey: ['bank-feed-changes'] });

  const accept = useMutation({
    mutationFn: async ({ change, copyId }: { change: BankFeedChange; copyId?: string }) => {
      const { data, error } = await supabase.rpc('accept_bank_feed_change', {
        ...seenChange(change),
        // The user confirms the end of this split in a dialog. A later split needs a new confirm.
        p_split_key: change.split_key ?? undefined,
        p_copy_id: copyId,
      });
      if (error) throw error;
      return data as { action: string; needs_category: boolean };
    },
    onSuccess: ({ action, needs_category }) => {
      if (action === 'swapped') {
        toast.success('The good copy is in your books now', { description: 'Your totals did not change.' });
      } else if (needs_category) {
        toast.info('The transaction has the bank values', { description: 'It is in the review list. Give it a category.' });
      } else {
        toast.success(action === 'excluded' ? 'The transaction is out of your books' : 'The transaction has the bank values');
      }
    },
    onError: (error: Error) => toast.error('The transaction did not change', { description: error.message }),
    onSettled: () => invalidateBankLedgerQueries(queryClient),
  });

  const undoDismiss = useMutation({
    mutationFn: async (change: BankFeedChange) => {
      const { error } = await supabase.rpc('dismiss_bank_feed_change', { ...seenChange(change), p_undo: true });
      if (error) throw error;
    },
    onError: (error: Error) => toast.error('The change is not in the list', { description: error.message }),
    onSettled: refreshList,
  });

  const dismiss = useMutation({
    mutationFn: async (change: BankFeedChange) => {
      const { error } = await supabase.rpc('dismiss_bank_feed_change', seenChange(change));
      if (error) throw error;
    },
    onSuccess: (_, change) =>
      toast.success('The transaction stays as it is', {
        duration: 10000,
        action: { label: 'Undo', onClick: () => undoDismiss.mutate(change) },
      }),
    onError: (error: Error) => toast.error('The list did not change', { description: error.message }),
    onSettled: refreshList,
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
    onSettled: () => Promise.all([
      invalidateBankLedgerQueries(queryClient),
      queryClient.invalidateQueries({ queryKey: ['bank-feed-repair'] }),
    ]),
  });
}
