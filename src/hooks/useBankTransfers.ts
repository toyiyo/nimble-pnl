import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';

export interface TransferSuggestion {
  outflow_id: string;
  outflow_bank: string;
  outflow_date: string;
  outflow_description: string;
  inflow_id: string;
  inflow_bank: string;
  inflow_date: string;
  inflow_description: string;
  amount: number;
  days_apart: number;
  /** The number of other pairs that also fit. */
  other_choices: number;
}

export interface OpenTransfer {
  bank_transaction_id: string;
  bank_name: string;
  other_bank_id: string;
  other_bank_name: string;
  entry_date: string;
  description: string;
  amount: number;
  /** A line that fits and did not join by itself. */
  other_side_id: string | null;
}

export type OneSidedTransferResult =
  | { action: 'posted' | 'unchanged' }
  | { action: 'other_side_exists'; other_side_id: string };

export function useTransferSuggestions(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['bank-transfer-suggestions', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('suggest_bank_transfers', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return (data ?? []) as TransferSuggestion[];
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

export function useOpenBankTransfers(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['open-bank-transfers', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_open_bank_transfers', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return (data ?? []) as OpenTransfer[];
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

export function useBankTransferMutations() {
  const queryClient = useQueryClient();
  const onSettled = () => invalidateBankLedgerQueries(queryClient);

  const undo = useMutation({
    mutationFn: async ({ transactionId, reason }: { transactionId: string; reason: string }) => {
      const { error } = await supabase.rpc('undo_bank_transfer', {
        p_transaction_id: transactionId,
        p_reason: reason,
      });
      if (error) throw error;
    },
    onSuccess: () => toast.success('Transfer undone. The lines are in For Review.'),
    onError: (error: Error) => toast.error('The transfer did not change', { description: error.message }),
    onSettled,
  });

  const accept = useMutation({
    mutationFn: async ({ firstId, secondId }: { firstId: string; secondId: string }) => {
      const { error } = await supabase.rpc('accept_bank_transfer', {
        p_transaction_id_1: firstId,
        p_transaction_id_2: secondId,
      });
      if (error) throw error;
    },
    onSuccess: (_, { firstId }) =>
      toast.success('Transfer recorded', {
        duration: 10000,
        action: { label: 'Undo', onClick: () => undo.mutate({ transactionId: firstId, reason: 'Undo by the user' }) },
      }),
    onError: (error: Error) => toast.error('The transfer did not post', { description: error.message }),
    onSettled,
  });

  const createOneSided = useMutation({
    mutationFn: async (input: { transactionId: string; otherBankId: string; ignoreOtherSide?: boolean }) => {
      const { data, error } = await supabase.rpc('create_one_sided_transfer', {
        p_transaction_id: input.transactionId,
        p_counter_bank_id: input.otherBankId,
        p_ignore_other_side: input.ignoreOtherSide ?? false,
      });
      if (error) throw error;
      return data as unknown as OneSidedTransferResult;
    },
    onSuccess: (result) => {
      if (result.action !== 'other_side_exists') toast.success('Transfer recorded');
    },
    onError: (error: Error) => toast.error('The transfer did not post', { description: error.message }),
    onSettled,
  });

  return { accept, createOneSided, undo };
}
