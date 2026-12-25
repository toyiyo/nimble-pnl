import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';

export interface SharedStatementUpload {
  upload_id: string;
  file_name: string;
  bank_name: string | null;
  line_count: number;
}

/** The older PDF uploads that still share one bank row. */
export function useSharedStatementUploads(restaurantId: string) {
  return useQuery({
    queryKey: ['shared-statement-uploads', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_shared_statement_uploads', { p_restaurant_id: restaurantId });
      if (error) throw error;
      return (data ?? []) as SharedStatementUpload[];
    },
    staleTime: 30000,
  });
}

export interface StatementMovePreview {
  line_count: number;
  total: number;
  token: string;
  /** The lines that stop the move. */
  problems: {
    bank_transaction_id: string;
    transaction_date: string;
    description: string;
    amount: number;
    problem: string;
  }[];
}

/** Shows what the move does. It changes nothing. */
export function useStatementMovePreview(uploadId: string, bankId: string) {
  return useQuery({
    queryKey: ['statement-move-preview', uploadId, bankId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('move_statement_upload', { p_upload_id: uploadId, p_bank_id: bankId });
      if (error) throw error;
      return data as unknown as StatementMovePreview;
    },
    enabled: !!bankId,
    staleTime: 0,
  });
}

export function useMoveStatementUpload() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ uploadId, bankId, token }: { uploadId: string; bankId: string; token: string }) => {
      const { data, error } = await supabase.rpc('move_statement_upload', {
        p_upload_id: uploadId,
        p_bank_id: bankId,
        p_confirm: true,
        p_preview_token: token,
      });
      if (error) throw error;
      return data as unknown as { line_count: number };
    },
    onSuccess: ({ line_count }) => toast.success(`${line_count} transactions moved to the account`),
    onError: (error: Error) => toast.error('The upload did not move', { description: error.message }),
    onSettled: () => invalidateBankLedgerQueries(queryClient),
  });
}

/** Adds a bank account that has no connection. Returns its id. */
export function useAddUnconnectedBank(restaurantId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (name: string) => {
      const { data, error } = await supabase
        .from('connected_banks')
        .insert({
          restaurant_id: restaurantId,
          stripe_financial_account_id: `csv_import_${crypto.randomUUID()}`,
          institution_name: name,
          status: 'connected',
        })
        .select('id')
        .single();
      if (error) throw error;
      // The new row has no lines, so the balance starts at 0.
      const { error: balanceError } = await supabase.from('bank_account_balances').insert({
        connected_bank_id: data.id,
        account_name: name,
        current_balance: 0,
      });
      if (balanceError) console.error('The balance row was not added:', balanceError);
      await invalidateBankLedgerQueries(queryClient);
      return data.id;
    },
    onError: (error: Error) => toast.error('The account was not added', { description: error.message }),
  });
}
