import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import type { RoleAllocationRule, TipShare } from '@/utils/tipPooling';
import type { ShareMethod, TipSource } from './useTipPoolSettings';

export interface TipSplit {
  id: string;
  restaurant_id: string;
  split_date: string;
  total_amount: number;
  status: 'draft' | 'approved' | 'archived';
  share_method: ShareMethod | null;
  tip_source: TipSource | null;
  notes: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TipSplitItem {
  id: string;
  tip_split_id: string;
  employee_id: string;
  amount: number;
  hours_worked: number | null;
  role: string | null;
  role_weight: number | null;
  manually_edited: boolean;
  applied_rule: RoleAllocationRule | null;
  created_at: string;
}

export interface TipSplitWithItems extends TipSplit {
  items: (TipSplitItem & {
    employee?: {
      name: string;
      position: string;
    };
  })[];
}

export interface CreateTipSplitInput {
  split_date: string;
  total_amount: number;
  share_method: ShareMethod;
  tip_source: TipSource;
  shares: TipShare[];
  notes?: string;
  status?: 'draft' | 'approved';
  /**
   * Tip-eligible employees with hours that the manager left out of this
   * split, each with a reason. When given, these replace the split's saved
   * exclusions. When undefined, the saved exclusions stay.
   */
  exclusions?: TipSplitExclusionInput[];
}

export interface TipSplitExclusionInput {
  employee_id: string;
  reason: string;
}

/** The longest reason the tip_split_exclusions CHECK accepts. */
export const MAX_EXCLUSION_REASON_LENGTH = 500;

/**
 * Build the tip_split_exclusions rows for a split. The server sets
 * excluded_by and created_at. A blank reason is an error, because the table
 * rejects it.
 */
export function buildExclusionRows(
  splitId: string,
  restaurantId: string,
  exclusions: TipSplitExclusionInput[],
) {
  const byEmployee = new Map<string, string>();
  for (const exclusion of exclusions) {
    const reason = exclusion.reason.trim();
    if (!reason) throw new Error('Each excluded employee needs a reason');
    byEmployee.set(exclusion.employee_id, reason.slice(0, MAX_EXCLUSION_REASON_LENGTH));
  }
  return [...byEmployee].map(([employee_id, reason]) => ({
    tip_split_id: splitId,
    restaurant_id: restaurantId,
    employee_id,
    reason,
  }));
}

/**
 * Build the tip_split_items rows for a set of shares.
 *
 * `applied_rule` is an audit record of why an employee received what they did —
 * it is written but never read back for display, because resuming a draft
 * re-derives amounts from current settings.
 */
export function buildSplitItemRows(splitId: string, shares: TipShare[]) {
  return shares.map(share => ({
    tip_split_id: splitId,
    employee_id: share.employeeId,
    amount: share.amountCents,
    hours_worked: share.hours ?? null,
    role: share.role ?? null,
    role_weight: null,
    manually_edited: false,
    applied_rule: share.appliedRule ?? null,
  }));
}

/**
 * Hook to manage tip splits (daily/weekly splits)
 */
export function useTipSplits(restaurantId: string | null, startDate?: string, endDate?: string) {
  const queryClient = useQueryClient();

  // The Tips page reads the exclusions and the previous split with these keys.
  const invalidateParticipantQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ['tip-split-exclusions'] });
    void queryClient.invalidateQueries({ queryKey: ['tip-split-previous-participants'] });
  };
  const { toast } = useToast();

  // Fetch tip splits for a date range
  const { data: splits, isLoading, isSuccess, error, refetch } = useQuery({
    queryKey: ['tip-splits', restaurantId, startDate, endDate],
    queryFn: async () => {
      if (!restaurantId) return [];

      let query = supabase
        .from('tip_splits')
        .select(`
          *,
          items:tip_split_items(
            *,
            employee:employees(name, position)
          )
        `)
        .eq('restaurant_id', restaurantId)
        .order('split_date', { ascending: false });

      if (startDate) {
        query = query.gte('split_date', startDate);
      }
      if (endDate) {
        query = query.lte('split_date', endDate);
      }

      const { data, error } = await query;

      if (error) throw error;
      return data as TipSplitWithItems[];
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  // Get split for a specific date (from cache - use for display only)
  const getSplitForDate = (date: string) => {
    return splits?.find(s => s.split_date === date);
  };

  // Check database directly for existing split (prevents race conditions)
  const checkExistingSplit = async (date: string): Promise<string | null> => {
    if (!restaurantId) return null;

    const { data } = await supabase
      .from('tip_splits')
      .select('id')
      .eq('restaurant_id', restaurantId)
      .eq('split_date', date)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    return data?.id || null;
  };

  // Helper: Update existing split
  const updateExistingSplit = async (
    existingId: string,
    input: CreateTipSplitInput,
    userId: string
  ): Promise<string> => {
    const { data: updatedSplit, error: updateError } = await supabase
      .from('tip_splits')
      .update({
        total_amount: input.total_amount,
        share_method: input.share_method,
        tip_source: input.tip_source,
        notes: input.notes,
        status: input.status || 'draft',
        approved_by: input.status === 'approved' ? userId : null,
        approved_at: input.status === 'approved' ? new Date().toISOString() : null,
      })
      .eq('id', existingId)
      .select()
      .single();

    if (updateError) throw updateError;

    // Delete old items
    const { error: deleteError } = await supabase
      .from('tip_split_items')
      .delete()
      .eq('tip_split_id', updatedSplit.id);

    if (deleteError) throw deleteError;
    return updatedSplit.id;
  };

  // Helper: Create new split
  const createNewSplit = async (
    input: CreateTipSplitInput,
    userId: string
  ): Promise<string> => {
    const { data: newSplit, error: insertError } = await supabase
      .from('tip_splits')
      .insert({
        restaurant_id: restaurantId!,
        split_date: input.split_date,
        total_amount: input.total_amount,
        share_method: input.share_method,
        tip_source: input.tip_source,
        notes: input.notes,
        status: input.status || 'draft',
        created_by: userId,
        approved_by: input.status === 'approved' ? userId : null,
        approved_at: input.status === 'approved' ? new Date().toISOString() : null,
      })
      .select()
      .single();

    if (insertError) throw insertError;
    return newSplit.id;
  };

  // Helper: Insert split items
  const insertSplitItems = async (splitId: string, input: CreateTipSplitInput): Promise<void> => {
    const items = buildSplitItemRows(splitId, input.shares);

    const { error: itemsError } = await supabase
      .from('tip_split_items')
      .insert(items);

    if (itemsError) throw itemsError;
  };

  // Helper: Replace the split's exclusions (who was left out, and why)
  const replaceSplitExclusions = async (
    splitId: string,
    exclusions: TipSplitExclusionInput[],
  ): Promise<void> => {
    const rows = buildExclusionRows(splitId, restaurantId!, exclusions);

    const { error: deleteError } = await supabase
      .from('tip_split_exclusions')
      .delete()
      .eq('tip_split_id', splitId);
    if (deleteError) throw deleteError;

    if (rows.length === 0) return;
    const { error: insertError } = await supabase
      .from('tip_split_exclusions')
      .insert(rows);
    if (insertError) throw insertError;
  };

  // Create or update tip split
  const { mutate: saveTipSplit, isPending: isSaving } = useMutation({
    mutationFn: async (input: CreateTipSplitInput) => {
      if (!restaurantId) throw new Error('No restaurant selected');

      // Validation: Cannot approve with empty shares or $0 total
      if (input.status === 'approved') {
        if (!input.shares || input.shares.length === 0) {
          throw new Error('Cannot approve tips without employee allocations');
        }
        const totalAllocated = input.shares.reduce((sum, s) => sum + s.amountCents, 0);
        if (totalAllocated === 0) {
          throw new Error('Cannot approve tips with $0 total allocation');
        }
      }

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      // Check database directly to prevent race conditions with stale cache
      const existingId = await checkExistingSplit(input.split_date);
      const splitId = existingId
        ? await updateExistingSplit(existingId, input, user.id)
        : await createNewSplit(input, user.id);

      await insertSplitItems(splitId, input);
      if (input.exclusions) {
        await replaceSplitExclusions(splitId, input.exclusions);
      }
      return splitId;
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tip-splits', restaurantId] });
      invalidateParticipantQueries();
      
      // Also update employee_tips for payroll integration
      if (variables.status === 'approved') {
        queryClient.invalidateQueries({ queryKey: ['payroll'] });
      }

      toast({
        title: variables.status === 'approved' ? 'Tips approved' : 'Draft saved',
        description: variables.status === 'approved' 
          ? 'Tip split has been finalized and recorded.'
          : 'Tip split saved as draft.',
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Error saving tip split',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // Delete a draft split
  const { mutate: deleteTipSplit, mutateAsync: deleteTipSplitAsync, isPending: isDeleting } = useMutation({
    mutationFn: async (splitId: string) => {
      // First delete tip_split_items to avoid FK constraint issues with audit
      const { error: itemsError } = await supabase
        .from('tip_split_items')
        .delete()
        .eq('tip_split_id', splitId);

      if (itemsError) throw itemsError;

      // Then delete the split (audit trigger will log with tip_split_id = NULL)
      const { error } = await supabase
        .from('tip_splits')
        .delete()
        .eq('id', splitId);

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tip-splits', restaurantId] });
      invalidateParticipantQueries();
      toast({
        title: 'Split deleted',
        description: 'The tip split has been removed.',
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Error deleting split',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // Reopen approved split for editing
  const { mutate: reopenSplit, isPending: isReopening } = useMutation({
    mutationFn: async (splitId: string) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      // Only an approved split can reopen. An archived split is locked for
      // payroll (a database trigger also stops it). The audit trigger logs.
      const { data: reopened, error: updateError } = await supabase
        .from('tip_splits')
        .update({
          status: 'draft',
          approved_by: null,
          approved_at: null
        })
        .eq('id', splitId)
        .eq('status', 'approved')
        .select('id');

      if (updateError) throw updateError;
      if (!reopened || reopened.length === 0) {
        throw new Error('Only an approved split can be reopened. A split locked for payroll stays locked.');
      }

      return splitId;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tip-splits', restaurantId] });
      toast({
        title: 'Split reopened',
        description: 'Tip split is now editable. Changes will be logged in audit trail.',
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Error reopening split',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  return {
    splits,
    isLoading,
    isSuccess,
    error,
    refetch,
    getSplitForDate,
    saveTipSplit,
    isSaving,
    deleteTipSplit,
    deleteTipSplitAsync,
    isDeleting,
    reopenSplit,
    isReopening,
  };
}
