import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';

export type NewAccountKind = 'checking' | 'savings' | 'credit_card';

export interface BankLedgerLink {
  connected_bank_id: string;
  institution_name: string;
  account_mask: string | null;
  bank_status: string;
  account_kind: string | null;
  ledger_account_id: string | null;
  account_code: string | null;
  account_name: string | null;
  account_type: string | null;
  /** More than 1 means that the row holds more than one statement upload. */
  upload_count: number;
  /** The names of other rows that use the same ledger account. */
  shares_account_with: string | null;
}

export interface LinkBankInput {
  bankId: string;
  accountId?: string;
  newAccount?: { kind: NewAccountKind; name: string };
}

export interface LinkBankResult {
  action: 'linked' | 'unchanged';
  ledger_account_id: string;
  entries_to_move: number;
}

export interface BankLedgerRepairPreview {
  token: string;
  move_count: number;
  closed_month_count: number;
  review_count: number;
  moves: Array<{
    bank_id: string;
    bank_name: string;
    account_mask: string | null;
    from_name: string;
    to_name: string;
    line_count: number;
    amount: number;
  }>;
  not_moved: Array<{
    journal_entry_id: string;
    entry_date: string;
    description: string;
    amount: number;
    status: 'closed_month' | 'review';
  }>;
}

export function useBankLedgerLinks(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['bank-ledger-links', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_bank_ledger_links', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return (data ?? []) as BankLedgerLink[];
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

export function useLinkBankLedgerAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ bankId, accountId, newAccount }: LinkBankInput) => {
      const { data, error } = await supabase.rpc('link_bank_ledger_account', {
        p_connected_bank_id: bankId,
        p_account_id: accountId,
        p_new_account_kind: newAccount?.kind,
        p_new_account_name: newAccount?.name,
      });
      if (error) throw error;
      return data as unknown as LinkBankResult;
    },
    onSuccess: () => {
      invalidateBankLedgerQueries(queryClient);
      toast.success('Bank account linked');
    },
    onError: (error: Error) => toast.error('The bank account did not link', { description: error.message }),
  });
}

export function useBankLedgerRepairPreview(restaurantId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['bank-ledger-repair', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('preview_bank_ledger_repair', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data as unknown as BankLedgerRepairPreview;
    },
    enabled: !!restaurantId && enabled,
    // The token must match the books, so the preview is never old.
    staleTime: 0,
  });
}

/**
 * Moves all entries of the report, in parts. Each part gives the token of the
 * next part. If a different user changes the books, the token is old and the
 * next part stops.
 */
export function useApplyBankLedgerRepair(restaurantId: string | null | undefined) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (previewToken: string) => {
      let token = previewToken;
      let total = 0;
      for (;;) {
        const { data, error } = await supabase.rpc('apply_bank_ledger_repair', {
          p_restaurant_id: restaurantId!,
          p_preview_token: token,
          p_confirm: true,
        });
        if (error) {
          throw total > 0 ? new Error(`${total} entries moved. Then the move stopped: ${error.message}`) : error;
        }
        const part = data as unknown as { moved: number; remaining: number; next_token: string };
        total += part.moved;
        // A part that moves nothing must also stop the loop.
        if (part.remaining === 0 || part.moved === 0) return total;
        token = part.next_token;
      }
    },
    onSuccess: (total) => toast.success(`${total} entries moved`),
    onError: (error: Error) => toast.error('The move is not complete', { description: error.message }),
    // An old token raises an error. The new preview then shows.
    onSettled: () => invalidateBankLedgerQueries(queryClient),
  });
}
