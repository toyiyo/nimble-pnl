import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import type { RuleProposal } from '@/types/bankProposals';

const CHANGED_QUERIES = [
  'bank-transactions', 'transaction-splits', 'chart-of-accounts', 'balance-sheet', 'income-statement', 'trial-balance',
  'bank-rule-proposals', 'categorization-rules-v2',
];

/** Accept, undo and rule changes move the ledger, so refresh the list and the reports. */
function useProposalAction<Args>(run: (args: Args) => PromiseLike<{ error: { message: string } | null }>, success: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (args: Args) => {
      const { error } = await run(args);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => toast.success(success),
    onError: (error: Error) => toast.error(error.message),
    // A refused action often means that the screen is old. Load it again.
    onSettled: () => {
      for (const key of CHANGED_QUERIES) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
}

export const useAcceptProposal = () => useProposalAction(
  (proposalId: string) => supabase.rpc('accept_bank_proposal', { p_proposal_id: proposalId }), 'Suggestion accepted');

export const useUndoAutomation = () => useProposalAction(
  (proposalId: string) => supabase.rpc('undo_bank_automation', { p_proposal_id: proposalId }), 'Posting undone');

export const useAcceptRuleProposal = () => useProposalAction(
  ({ id, autoApply }: { id: string; autoApply: boolean }) =>
    supabase.rpc('accept_rule_proposal', { p_rule_proposal_id: id, p_auto_apply: autoApply }), 'Rule created');

export const useDismissRuleProposal = () => useProposalAction(
  (id: string) => supabase.rpc('dismiss_rule_proposal', { p_rule_proposal_id: id }), 'Suggestion dismissed');

export function useRuleProposals(restaurantId: string | null | undefined) {
  return useQuery({
    queryKey: ['bank-rule-proposals', restaurantId],
    queryFn: async (): Promise<RuleProposal[]> => {
      const { data, error } = await supabase
        .from('categorization_rule_proposals')
        .select(`
          id, vendor_key, direction,
          account:chart_of_accounts(account_name, account_code),
          connected_bank:connected_banks(institution_name, account_mask)
        `)
        .eq('restaurant_id', restaurantId as string)
        .eq('status', 'open')
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      return data as unknown as RuleProposal[];
    },
    enabled: !!restaurantId,
    staleTime: 30_000,
  });
}
