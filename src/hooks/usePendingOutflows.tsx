import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRestaurantContext } from "@/contexts/RestaurantContext";
import { toast } from "sonner";
import { useMemo } from "react";
import { MatchAmountDiffersError } from "@/lib/matchAmountDiffers";
import type { PendingOutflow, PendingOutflowMatch, CreatePendingOutflowInput, UpdatePendingOutflowInput } from "@/types/pending-outflows";

export function usePendingOutflows(options?: { enabled?: boolean }) {
  const { selectedRestaurant } = useRestaurantContext();

  return useQuery({
    queryKey: ['pending-outflows', selectedRestaurant?.restaurant_id],
    queryFn: async () => {
      if (!selectedRestaurant?.restaurant_id) throw new Error('No restaurant selected');

      const { data, error } = await supabase
        .from('pending_outflows')
        .select(`
          *,
          chart_account:chart_of_accounts!category_id(
            id,
            account_name
          )
        `)
        .eq('restaurant_id', selectedRestaurant.restaurant_id)
        .order('issue_date', { ascending: false });

      if (error) throw error;
      return data as PendingOutflow[];
    },
    enabled: !!selectedRestaurant?.restaurant_id && (options?.enabled ?? true),
    staleTime: 30000, // 30 seconds
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });
}

export function usePendingOutflowMatches(pendingOutflowId?: string, options?: { enabled?: boolean }) {
  const { selectedRestaurant } = useRestaurantContext();

  return useQuery({
    queryKey: ['pending-outflow-matches', selectedRestaurant?.restaurant_id, pendingOutflowId],
    queryFn: async () => {
      if (!selectedRestaurant?.restaurant_id) throw new Error('No restaurant selected');

      const { data, error } = await supabase.rpc('suggest_pending_outflow_matches', {
        p_restaurant_id: selectedRestaurant.restaurant_id,
        p_pending_outflow_id: pendingOutflowId || null,
      });

      if (error) throw error;
      return (data || []) as PendingOutflowMatch[];
    },
    enabled: !!selectedRestaurant?.restaurant_id && (options?.enabled ?? true),
    staleTime: 30000,
  });
}

// Both confirmMatch and unlinkMatch change the same pending-outflow /
// bank-transaction pair, so both must invalidate the same query keys.
export function invalidatePendingOutflowMatchQueries(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: ['pending-outflows'] });
  void queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
  void queryClient.invalidateQueries({ queryKey: ['pending-outflow-matches'] });
  void queryClient.invalidateQueries({ queryKey: ['bank-feed-changes'] });
  void queryClient.invalidateQueries({ queryKey: ['income-statement'] });
  void queryClient.invalidateQueries({ queryKey: ['balance-sheet'] });
  void queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
}

interface ConfirmMatchInput {
  pendingOutflowId: string;
  bankTransactionId: string;
  /** The user saw that the two amounts differ. */
  confirmAmount?: boolean;
  /** The caller shows the difference, so the hook shows no toast. */
  showsDifference?: boolean;
}

export function usePendingOutflowMutations() {
  const { selectedRestaurant } = useRestaurantContext();
  const queryClient = useQueryClient();

  const createPendingOutflow = useMutation({
    mutationFn: async (input: CreatePendingOutflowInput) => {
      if (!selectedRestaurant?.restaurant_id) throw new Error('No restaurant selected');

      const { data, error } = await supabase
        .from('pending_outflows')
        .insert({
          restaurant_id: selectedRestaurant.restaurant_id,
          ...input,
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pending-outflows'] });
      toast.success('Expense added successfully');
    },
    onError: (error) => {
      toast.error(`Failed to add expense: ${error.message}`);
    },
  });

  const updatePendingOutflow = useMutation({
    mutationFn: async ({ id, input }: { id: string; input: UpdatePendingOutflowInput }) => {
      const { data, error } = await supabase
        .from('pending_outflows')
        .update(input)
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['pending-outflows'] });
      // The amount, the date and the category change the lines that can match this expense.
      // Each card has its own query, so refresh only this expense and the list of all matches.
      void queryClient.invalidateQueries({
        queryKey: ['pending-outflow-matches', data.restaurant_id],
        predicate: ({ queryKey }) => queryKey[2] === undefined || queryKey[2] === data.id,
      });
      void queryClient.invalidateQueries({
        queryKey: ['bank-transactions', data.restaurant_id, 'expense-match-lines', data.id],
      });
      toast.success('Expense updated successfully');
    },
    onError: (error) => {
      toast.error(`Failed to update expense: ${error.message}`);
    },
  });

  const voidPendingOutflow = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      const { data, error } = await supabase
        .from('pending_outflows')
        .update({
          status: 'voided',
          voided_at: new Date().toISOString(),
          voided_reason: reason,
        })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pending-outflows'] });
      toast.success('Expense voided');
    },
    onError: (error) => {
      toast.error(`Failed to void expense: ${error.message}`);
    },
  });

  const confirmMatch = useMutation({
    mutationFn: async ({ pendingOutflowId, bankTransactionId, confirmAmount = false }: ConfirmMatchInput) => {
      // One database transaction checks both rows, posts the entry and closes
      // the expense. A second match of either row fails with no change.
      const { data, error } = await supabase.rpc('confirm_pending_outflow_match', {
        p_pending_outflow_id: pendingOutflowId,
        p_bank_transaction_id: bankTransactionId,
        p_confirm_amount: confirmAmount,
      });
      if (error) throw error;
      const result = data as unknown as
        | { action: 'amount_differs'; expense_amount: number; bank_amount: number }
        | { action: 'matched'; categorized: boolean };
      if (result.action === 'amount_differs') {
        throw new MatchAmountDiffersError(result.expense_amount, result.bank_amount);
      }
      const { categorized } = result;

      return {
        pendingOutflowId,
        bankTransactionId,
        categorized,
      };
    },
    onSuccess: (data) => {
      invalidatePendingOutflowMatchQueries(queryClient);
      toast.success(
        data.categorized
          ? 'Expense matched and cleared'
          : 'Expense matched. Categorize the transaction on the Banking page.'
      );
    },
    onError: (error, input) => {
      if (error instanceof MatchAmountDiffersError) {
        if (input.showsDifference) return;
        toast.warning('The amounts differ', {
          description: error.message,
          duration: 15000,
          action: {
            label: 'Match anyway',
            onClick: () => confirmMatch.mutate({ ...input, confirmAmount: true }),
          },
        });
        return;
      }
      // The categorize function raises these two messages.
      if (error.message.includes('reconciled')) {
        toast.error('This transaction is reconciled. Reclassify it from the Banking page instead.');
      } else if (error.message.includes('closed fiscal period')) {
        toast.error('This transaction is in a closed fiscal period. Reopen the period before you match it.');
      } else {
        toast.error(`Failed to confirm match: ${error.message}`);
      }
    },
  });

  const unlinkMatch = useMutation({
    mutationFn: async (pendingOutflowId: string) => {
      const { data, error } = await supabase.rpc('unlink_pending_outflow', {
        p_pending_outflow_id: pendingOutflowId,
      });

      if (error) throw error;
      return data as { category_kept: boolean; status: string };
    },
    onSuccess: (data) => {
      invalidatePendingOutflowMatchQueries(queryClient);
      if (data.category_kept) {
        toast.info('Match undone. The transaction keeps its category.');
      } else {
        toast.success('Match undone');
      }
    },
    onError: (error) => {
      toast.error(`Failed to undo match: ${error.message}`);
    },
  });

  const deletePendingOutflow = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from('pending_outflows')
        .delete()
        .eq('id', id);

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pending-outflows'] });
      toast.success('Expense deleted');
    },
    onError: (error) => {
      toast.error(`Failed to delete expense: ${error.message}`);
    },
  });

  return {
    createPendingOutflow,
    updatePendingOutflow,
    voidPendingOutflow,
    confirmMatch,
    unlinkMatch,
    deletePendingOutflow,
  };
}

// Hook to get pending outflows summary
export function usePendingOutflowsSummary() {
  const { data: pendingOutflows } = usePendingOutflows();

  return useMemo(() => {
    if (!pendingOutflows) {
      return {
        totalPending: 0,
        pendingCount: 0,
        byCategory: {} as Record<string, number>,
      };
    }

    const activePending = pendingOutflows.filter(
      (outflow) => ['pending', 'stale_30', 'stale_60', 'stale_90'].includes(outflow.status)
    );

    const totalPending = activePending.reduce((sum, outflow) => sum + outflow.amount, 0);
    const pendingCount = activePending.length;

    // Group by category
    const byCategory: Record<string, number> = {};
    activePending.forEach((outflow) => {
      const categoryName = outflow.chart_account?.account_name || 'Uncategorized';
      byCategory[categoryName] = (byCategory[categoryName] || 0) + outflow.amount;
    });

    return {
      totalPending,
      pendingCount,
      byCategory,
    };
  }, [pendingOutflows]);
}
