import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useLedgerMutation } from '@/hooks/useLedgerMutation';
import { summarizeRun } from '@/lib/monthlyEntries';
import { asPagedRows, fetchAllRows } from '@/utils/fetchAllRows';
import type { Database, Json } from '@/integrations/supabase/types';
import type { MonthlyEntryRow } from '@/lib/monthlyEntries';

export type ScheduleKind = 'loan_costs' | 'franchise_fee' | 'landlord_allowance' | 'other';
export type AmortizationSchedule = Database['public']['Functions']['get_amortization_schedules']['Returns'][number];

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

export interface MonthlyRunInput {
  month: string;
  items?: string[];
  /** The date in an open month that the user chose for a closed month. */
  entryDate?: string;
}

export function useMonthlyEntryList(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['monthly-entries', restaurantId],
    queryFn: async () => {
      // One row for each item and month. An older restaurant can have more than one page.
      const { rows } = await fetchAllRows<MonthlyEntryRow>((from, to) =>
        asPagedRows<MonthlyEntryRow>(
          supabase.rpc('get_monthly_entries', { p_restaurant_id: restaurantId ?? '' })
            .order('entry_month').order('item_name').order('item_id').range(from, to),
        ));
      return rows;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });
}

export function useMonthlyEntries(restaurantId: string | undefined) {
  const entries = useMonthlyEntryList(restaurantId);

  const schedules = useQuery({
    queryKey: ['amortization-schedules', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_amortization_schedules', { p_restaurant_id: restaurantId ?? '' });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  const settings = useQuery({
    queryKey: ['monthly-entry-settings', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('monthly_entry_settings')
        .select('auto_from_month')
        .eq('restaurant_id', restaurantId ?? '')
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  const runMonth = useLedgerMutation({
    run: async ({ month, items, entryDate }: MonthlyRunInput) => {
      const { data, error } = await supabase.rpc('run_monthly_entries', {
        p_restaurant_id: restaurantId ?? '',
        p_month: month,
        p_items: items,
        p_entry_date: entryDate,
      });
      if (error) throw error;
      return summarizeRun(data);
    },
    success: ({ posted, notPosted }) => ({
      title: `Posted ${posted} ${posted === 1 ? 'entry' : 'entries'}`,
      description: notPosted.length > 0 ? `Not posted: ${notPosted.join(', ')}` : undefined,
    }),
  });

  const saveSchedule = useLedgerMutation({
    run: async (schedule: ScheduleInput) => {
      const { error } = await supabase.rpc('save_amortization_schedule', {
        p_restaurant_id: restaurantId ?? '',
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
        p_restaurant_id: restaurantId ?? '',
        // The function takes NULL to turn the job off. The generated type has no NULL.
        p_from_month: fromMonth as string,
      });
      if (error) throw error;
      return fromMonth;
    },
    success: (fromMonth) => ({ title: fromMonth ? 'Automatic posting is on' : 'Automatic posting is off' }),
  });

  return {
    entries: entries.data ?? [],
    schedules: schedules.data ?? [],
    autoFromMonth: settings.data?.auto_from_month ?? null,
    isLoading: entries.isLoading || schedules.isLoading,
    error: entries.error ?? schedules.error ?? settings.error,
    runMonth,
    saveSchedule,
    stopSchedule,
    setAuto,
  };
}
