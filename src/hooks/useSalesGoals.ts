import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { usePermissions } from '@/hooks/usePermissions';
import { useTodayInTimezone } from '@/hooks/useTodayInTimezone';

import type {
  GoalPeriod,
  GoalTargetType,
  ItemOptionRow,
  SalesGoalProgress,
} from '@/lib/salesGoals';

import { supabase } from '@/integrations/supabase/client';
import { keepDataUnlessRestaurantChanged } from '@/lib/react-query-config';
import { safeTz } from '@/lib/restaurantClock';

// Data hooks for the item sales goals page (design section 8.2).

const PROGRESS_PREFIX = 'sales-goal-progress';
const ITEM_OPTIONS_PREFIX = 'sales-goal-item-options';
const STALE_TIME = 60_000;
const PROGRESS_PERIODS = 6;

/** The get_sales_goal_progress result (design 7.1). */
export interface SalesGoalProgressData {
  today: string;
  goals: SalesGoalProgress[];
}

/** The get_sales_goal_item_options result (design 7.2). */
interface SalesGoalItemOptionsData {
  items: ItemOptionRow[];
  pos_systems: string[];
}

/** The goal columns that a save writes. */
export interface SaveSalesGoalInput {
  name: string;
  item_names: string[];
  pos_system: string | null;
  target_type: GoalTargetType;
  target_value: number;
  period: GoalPeriod;
  /** Set for an edit. Not set for a create. */
  id?: string;
  /** The updated_at string that the dialog loaded. Required for an edit. */
  loadedUpdatedAt?: string;
}

export const GOAL_CONFLICT_MESSAGE =
  'Someone changed or archived this goal. Close and open it again to see the latest version.';

export const GOAL_ARCHIVE_FAILED_MESSAGE =
  'The app could not archive the goal. Reload the page and try again.';

/** The edit guard matched zero rows: another user changed or archived the goal. */
export class GoalConflictError extends Error {
  constructor() {
    super(GOAL_CONFLICT_MESSAGE);
    this.name = 'GoalConflictError';
  }
}

export function salesGoalProgressKey(restaurantId: string | null | undefined, today: string) {
  return [PROGRESS_PREFIX, restaurantId, today] as const;
}

export function salesGoalItemOptionsKey(restaurantId: string | null | undefined) {
  return [ITEM_OPTIONS_PREFIX, restaurantId] as const;
}

function progressPrefix(restaurantId: string | null | undefined) {
  return [PROGRESS_PREFIX, restaurantId] as const;
}

/**
 * Goal progress for the restaurant. The key holds the restaurant-local date.
 * useTodayInTimezone checks the date each minute and on focus, so the key
 * changes at local midnight on an idle page too (design 8.2).
 * The old grid stays on screen while the new date loads. It does not stay
 * when the restaurant changes.
 */
export function useSalesGoalProgress(
  restaurantId: string | null | undefined,
  timeZone: string | null | undefined,
) {
  const { hasCapability } = usePermissions();
  // safeTz uses the same America/Chicago fallback as public._sales_goal_local_today.
  const today = useTodayInTimezone(safeTz(timeZone));

  return useQuery({
    queryKey: salesGoalProgressKey(restaurantId, today),
    queryFn: async (): Promise<SalesGoalProgressData> => {
      const { data, error } = await supabase.rpc('get_sales_goal_progress', {
        p_restaurant_id: restaurantId as string,
        p_periods: PROGRESS_PERIODS,
      });
      if (error) throw error;
      return data as unknown as SalesGoalProgressData;
    },
    enabled: !!restaurantId && hasCapability('view:goals'),
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
    placeholderData: keepDataUnlessRestaurantChanged<SalesGoalProgressData>(restaurantId ?? null),
    // The RPC reads the server clock. If the client clock is ahead, the first
    // fetch after midnight can still return the old day. Fetch again each
    // minute until the server date reaches the key date.
    refetchInterval: (query) => {
      const serverToday = query.state.data?.today;
      return serverToday !== undefined && serverToday < today ? STALE_TIME : false;
    },
  });
}

/** Item picker options. It loads only while the form dialog is open. */
export function useSalesGoalItemOptions(restaurantId: string | null | undefined, dialogOpen: boolean) {
  const { hasCapability } = usePermissions();

  return useQuery({
    queryKey: salesGoalItemOptionsKey(restaurantId),
    queryFn: async (): Promise<SalesGoalItemOptionsData> => {
      const { data, error } = await supabase.rpc('get_sales_goal_item_options', {
        p_restaurant_id: restaurantId as string,
      });
      if (error) throw error;
      return data as unknown as SalesGoalItemOptionsData;
    },
    enabled: !!restaurantId && dialogOpen && hasCapability('manage:goals'),
    staleTime: STALE_TIME,
  });
}

/**
 * Create or edit a goal. An edit guards on id, is_active and the loaded
 * updated_at (design section 11). Zero rows back throws GoalConflictError.
 */
export function useSaveSalesGoal(restaurantId: string | null | undefined) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: SaveSalesGoalInput): Promise<void> => {
      const columns = {
        name: input.name,
        item_names: input.item_names,
        pos_system: input.pos_system,
        target_type: input.target_type,
        target_value: input.target_value,
        period: input.period,
      };

      if (!input.id) {
        const { error } = await supabase
          .from('sales_goals')
          .insert({ restaurant_id: restaurantId as string, ...columns });
        if (error) throw error;
        return;
      }

      if (!input.loadedUpdatedAt) throw new GoalConflictError();
      const { data, error } = await supabase
        .from('sales_goals')
        .update(columns)
        .eq('id', input.id)
        .eq('is_active', true)
        .eq('updated_at', input.loadedUpdatedAt)
        .select('id');
      if (error) throw error;
      if (!data?.length) throw new GoalConflictError();
    },
    // Do not return the promise: the dialog stays locked until the mutation
    // ends, and a slow refetch must not keep it locked.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: progressPrefix(restaurantId) });
    },
  });
}

/**
 * Archive a goal: is_active = false. The goal leaves the cache at once.
 * Zero rows back (RLS refused the row, or the row is gone) is an error.
 */
export function useArchiveSalesGoal(restaurantId: string | null | undefined) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (goalId: string): Promise<string> => {
      const { data, error } = await supabase
        .from('sales_goals')
        .update({ is_active: false })
        .eq('id', goalId)
        .select('id');
      if (error) throw error;
      if (!data?.length) throw new Error(GOAL_ARCHIVE_FAILED_MESSAGE);
      return goalId;
    },
    onSuccess: (goalId) => {
      queryClient.setQueriesData<SalesGoalProgressData>(
        { queryKey: progressPrefix(restaurantId) },
        (old) => (old ? { ...old, goals: old.goals.filter((goal) => goal.id !== goalId) } : old),
      );
      return queryClient.invalidateQueries({ queryKey: progressPrefix(restaurantId) });
    },
  });
}
