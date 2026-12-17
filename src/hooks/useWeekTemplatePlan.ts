import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';

import type { TemplateMergeMode, TemplateTimeOffMode } from '@/types/scheduling';
import type { WeekPlan } from '@/lib/schedulePlanTemplates';

import { loadWeekPlanInput, planWeek } from '@/lib/schedulePlanTemplates';

export const WEEK_TEMPLATE_PLAN_STALE_MESSAGE =
  'The schedule changed after this preview. Review the new preview, then apply again.';

const ERROR_TEXT: Record<string, string> = {
  PT409: WEEK_TEMPLATE_PLAN_STALE_MESSAGE,
  '55P03': 'Another change is in progress. Try again.',
  '42501': 'You do not have permission to change this schedule.',
};

/** The result of `apply_week_template_plan`. */
export interface ApplyWeekTemplatePlanResult {
  application_id: string;
  deleted_count: number;
  changed_count: number;
  inserted_count: number;
  trade_count: number;
}

export function weekTemplatePlanKey(
  restaurantId: string | null,
  templateId: string | null,
  mondayISO: string | null,
  mode: TemplateMergeMode,
  timeOff: TemplateTimeOffMode,
) {
  return ['week_template_plan', restaurantId, templateId, mondayISO, mode, timeOff] as const;
}

/** The inline text for an apply or plan error. `22023` keeps the server text. */
export function templatePlanErrorMessage(error: unknown): string {
  const err = error as { code?: string; message?: string } | null;
  if (err?.code && ERROR_TEXT[err.code]) return ERROR_TEXT[err.code];
  return err?.message || 'The template could not be applied. Try again.';
}

/** The number of operations the apply writes. */
export function planChangeCount(plan: WeekPlan): number {
  return plan.operations.insert.length + plan.operations.change.length + plan.operations.delete.length;
}

export function isStalePlanError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'PT409';
}

interface WeekTemplatePlanArgs {
  restaurantId: string | null;
  templateId: string | null;
  /** The restaurant-local Monday, `YYYY-MM-DD`. Null until the user picks a week. */
  mondayISO: string | null;
  mode: TemplateMergeMode;
  timeOff: TemplateTimeOffMode;
  tz: string;
}

/**
 * The dry-run plan of a template apply. `staleTime: 0`, so each new week,
 * mode or time-off choice plans again from fresh rows.
 */
export function useWeekTemplatePlan({ restaurantId, templateId, mondayISO, mode, timeOff, tz }: WeekTemplatePlanArgs) {
  return useQuery({
    queryKey: weekTemplatePlanKey(restaurantId, templateId, mondayISO, mode, timeOff),
    queryFn: async (): Promise<WeekPlan> => {
      if (!restaurantId || !templateId || !mondayISO) throw new Error('No week selected');
      const load = await loadWeekPlanInput(supabase, restaurantId, templateId, mondayISO, tz);
      return planWeek({ ...load, mode, timeOff });
    },
    enabled: !!restaurantId && !!templateId && !!mondayISO,
    staleTime: 0,
    retry: false,
  });
}

/**
 * Sends the exact plan on screen to the executor. A `PT409` refetches the
 * plan, so the user can confirm the new plan.
 */
export function useApplyTemplatePlan(restaurantId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      templateId, mondayISO, plan,
    }: {
      templateId: string; mondayISO: string; plan: WeekPlan;
    }): Promise<ApplyWeekTemplatePlanResult> => {
      if (!restaurantId) throw new Error('No restaurant selected');
      // The generated types do not have this RPC yet.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase.rpc as any)('apply_week_template_plan', {
        p_restaurant_id: restaurantId,
        p_template_id: templateId,
        p_week_start: mondayISO,
        p_mode: plan.mode,
        p_operations: plan.operations,
        p_expected: plan.expected,
      });
      if (error) throw error;
      return data as ApplyWeekTemplatePlanResult;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['shifts', restaurantId] });
      void queryClient.invalidateQueries({ queryKey: ['employees', restaurantId] });
      void queryClient.invalidateQueries({ queryKey: ['shift_trades', restaurantId] });
      void queryClient.invalidateQueries({ queryKey: ['schedule_change_logs', restaurantId] });
      void queryClient.invalidateQueries({ queryKey: ['week_template_plan', restaurantId] });
    },
    onError: (error) => {
      if (isStalePlanError(error)) {
        void queryClient.invalidateQueries({ queryKey: ['week_template_plan', restaurantId] });
      }
    },
  });
}
