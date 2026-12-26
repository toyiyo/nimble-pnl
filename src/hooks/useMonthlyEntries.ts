import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useLedgerMutation } from '@/hooks/useLedgerMutation';
import { summarizeRun } from '@/lib/monthlyEntries';
import type { Database, Json } from '@/integrations/supabase/types';
import type { MonthlyEntryRow } from '@/lib/monthlyEntries';

export type ScheduleKind = 'loan_costs' | 'franchise_fee' | 'landlord_allowance' | 'other';
export type MonthSummary = Database['public']['Functions']['get_monthly_entry_summary']['Returns'][number];
export type AmortizationSchedule = Database['public']['Functions']['get_amortization_schedules']['Returns'][number];

export const SCHEDULE_LABELS: Record<ScheduleKind, string> = {
  loan_costs: 'Loan costs',
  franchise_fee: 'Franchise fee',
  landlord_allowance: 'Landlord allowance',
  other: 'Other schedule',
};

export interface ScheduleInput {
  id: string;
  kind: ScheduleKind;
  name: string;
  total_amount: number;
  months: number;
  /** First day of the first month: 2026-01-01. */
  start_month: string;
  debit_account_id: string;
  credit_account_id: string;
  notes: string | null;
}

export interface UndoMonthInput {
  itemType: 'asset' | 'schedule';
  itemId: string;
  month: string;
  reversalDate?: string;
}

export interface MonthlyRunInput {
  month: string;
  /** The date in an open month that the user chose for a closed month. */
  entryDate?: string;
}

/** The items of one month. The panel loads them when the user opens the month. */
export function useMonthItems(restaurantId: string, month: string | null) {
  return useQuery({
    queryKey: ['monthly-entries', restaurantId, month],
    queryFn: () => fetchMonthItems(restaurantId, month ?? ''),
    enabled: month !== null,
    staleTime: 30000,
  });
}

async function fetchMonthItems(restaurantId: string, month: string): Promise<MonthlyEntryRow[]> {
  const { data, error } = await supabase.rpc('get_monthly_entries', {
    p_restaurant_id: restaurantId,
    p_from_month: month,
    p_through_month: month,
  });
  if (error) throw error;
  return data as MonthlyEntryRow[];
}

/** The number of assets that have a complete month with no entry. */
export function useAssetsDueCount(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['assets-due-count', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('count_assets_due', { p_restaurant_id: restaurantId ?? '' });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

/** Undo one posted month of an asset or a schedule. */
export function useUndoMonthlyEntry() {
  return useLedgerMutation({
    run: async ({ itemType, itemId, month, reversalDate }: UndoMonthInput) => {
      const { error } = await supabase.rpc('undo_monthly_entry', {
        p_item_type: itemType,
        p_item_id: itemId,
        p_month: month,
        p_reason: 'The user undid this month',
        p_reversal_date: reversalDate,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Entry reversed. The month is open again' }),
  });
}

export function useMonthlyEntries(restaurantId: string) {
  const months = useQuery({
    queryKey: ['monthly-entry-summary', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_monthly_entry_summary', { p_restaurant_id: restaurantId });
      if (error) throw error;
      return data;
    },
    staleTime: 30000,
  });

  const schedules = useQuery({
    queryKey: ['amortization-schedules', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_amortization_schedules', { p_restaurant_id: restaurantId });
      if (error) throw error;
      return data;
    },
    staleTime: 30000,
  });

  const settings = useQuery({
    queryKey: ['monthly-entry-settings', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('monthly_entry_settings')
        .select('auto_from_month')
        .eq('restaurant_id', restaurantId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: 30000,
  });

  const runMonth = useLedgerMutation({
    run: async ({ month, entryDate }: MonthlyRunInput) => {
      // A date in an open month applies only to items that the user names.
      const items = entryDate
        ? (await fetchMonthItems(restaurantId, month)).filter((row) => row.status === 'closed').map((row) => row.item_id)
        : undefined;
      const { data, error } = await supabase.rpc('run_monthly_entries', {
        p_restaurant_id: restaurantId,
        p_month: month,
        p_items: items,
        p_entry_date: entryDate,
      });
      if (error) throw error;
      const result = summarizeRun(data);
      if (result.posted === 0 && result.notPosted.length > 0) throw new Error(result.notPosted.join('. '));
      return result;
    },
    success: ({ posted, notPosted }) => ({
      title: `Posted ${posted} ${posted === 1 ? 'entry' : 'entries'}`,
      description: notPosted.length > 0 ? `Not posted: ${notPosted.join('. ')}` : undefined,
    }),
  });

  const saveSchedule = useLedgerMutation({
    run: async (schedule: ScheduleInput) => {
      const { error } = await supabase.rpc('save_amortization_schedule', {
        p_restaurant_id: restaurantId,
        p_schedule: schedule as unknown as Json,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Schedule saved' }),
  });

  const stopSchedule = useLedgerMutation({
    run: async ({ scheduleId, lastMonth }: { scheduleId: string; lastMonth: string }) => {
      const { error } = await supabase.rpc('stop_amortization_schedule', {
        p_schedule_id: scheduleId,
        p_last_month: lastMonth,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Schedule stopped' }),
  });

  const setAuto = useLedgerMutation({
    run: async (fromMonth: string | null) => {
      const { error } = await supabase.rpc('set_monthly_entries_auto', {
        p_restaurant_id: restaurantId,
        // The function takes NULL to turn the job off. The generated type has no NULL.
        p_from_month: fromMonth as string,
      });
      if (error) throw error;
      return fromMonth;
    },
    success: (fromMonth) => ({ title: fromMonth ? 'Automatic posting is on' : 'Automatic posting is off' }),
  });

  return {
    months: months.data ?? [],
    schedules: schedules.data ?? [],
    autoFromMonth: settings.data?.auto_from_month ?? null,
    isLoading: months.isLoading || schedules.isLoading || settings.isLoading,
    error: months.error ?? schedules.error ?? settings.error,
    runMonth,
    saveSchedule,
    stopSchedule,
    setAuto,
  };
}
