import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';

export interface SavedTipSplitExclusion {
  employee_id: string;
  reason: string;
}

/**
 * Employee ids in the latest saved split before `splitDate`, or null when
 * the restaurant has no earlier split. The "New - added automatically" badge
 * marks people who are not in this list.
 */
export async function fetchPreviousSplitEmployeeIds(
  restaurantId: string,
  splitDate: string,
): Promise<string[] | null> {
  const { data, error } = await supabase
    .from('tip_splits')
    .select('id, items:tip_split_items(employee_id)')
    .eq('restaurant_id', restaurantId)
    .lt('split_date', splitDate)
    .in('status', ['draft', 'approved', 'archived'])
    .order('split_date', { ascending: false })
    .limit(1);

  if (error) throw error;
  const previous = data?.[0];
  if (!previous) return null;
  const items = (previous.items ?? []) as Array<{ employee_id: string }>;
  return items.map((item) => item.employee_id);
}

/** One shared empty list, so the result keeps the same reference between renders. */
const NO_EXCLUSIONS: SavedTipSplitExclusion[] = [];

/** The saved exclusions (employee and reason) of one split. */
export async function fetchSplitExclusions(splitId: string): Promise<SavedTipSplitExclusion[]> {
  const { data, error } = await supabase
    .from('tip_split_exclusions')
    .select('employee_id, reason')
    .eq('tip_split_id', splitId);

  if (error) throw error;
  return data ?? [];
}

/**
 * The context the Tips page needs to decide who is in a split: who was in the
 * previous split, and who this split already excludes (on resume).
 */
export function useTipSplitParticipants(
  restaurantId: string | null,
  splitDate: string | null,
  splitId: string | null,
) {
  const previous = useQuery({
    queryKey: ['tip-split-previous-participants', restaurantId, splitDate],
    queryFn: () => fetchPreviousSplitEmployeeIds(restaurantId as string, splitDate as string),
    enabled: !!restaurantId && !!splitDate,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  const exclusions = useQuery({
    queryKey: ['tip-split-exclusions', splitId],
    queryFn: () => fetchSplitExclusions(splitId as string),
    enabled: !!splitId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  return {
    previousSplitEmployeeIds: previous.data ?? null,
    isPreviousLoading: previous.isLoading,
    previousError: previous.error,
    savedExclusions: exclusions.data ?? NO_EXCLUSIONS,
    /** True only after a read returned data. A paused (offline) read is not a success. */
    isExclusionsSuccess: exclusions.isSuccess,
    exclusionsError: exclusions.error,
    refetchExclusions: exclusions.refetch,
  };
}
