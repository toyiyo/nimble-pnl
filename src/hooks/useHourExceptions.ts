import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

import type { HourException, HourExceptionForm } from '@/lib/hourExceptions';
import { hourExceptionErrorMessage, toHourExceptionPayload } from '@/lib/hourExceptions';

const HOUR_EXCEPTION_COLUMNS =
  'id, restaurant_id, exception_date, kind, open_time, close_time, label, created_by, created_at, updated_at';

/** Stable fallback while `data` is undefined, so downstream memos do not re-run. */
const NO_EXCEPTIONS: HourException[] = [];

/** PostgREST returns at most `max_rows` (1000) rows per request. Read in pages of this size. */
export const HOUR_EXCEPTION_PAGE_SIZE = 1000;

/**
 * Reads the hour exceptions of a restaurant.
 * `fromDate` and `toDate` are restaurant-local `YYYY-MM-DD` strings (inclusive).
 */
export function useHourExceptions(
  restaurantId: string | null | undefined,
  fromDate?: string,
  toDate?: string,
) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['hour-exceptions', restaurantId, fromDate ?? 'all', toDate ?? 'all'],
    queryFn: async () => {
      // Read every page. A single request stops at `max_rows`, which can hide the newest rows.
      const rows: HourException[] = [];
      for (let start = 0; ; start += HOUR_EXCEPTION_PAGE_SIZE) {
        let query = supabase
          .from('restaurant_hour_exceptions')
          .select(HOUR_EXCEPTION_COLUMNS)
          .eq('restaurant_id', restaurantId as string);
        if (fromDate) query = query.gte('exception_date', fromDate);
        if (toDate) query = query.lte('exception_date', toDate);

        const { data, error } = await query
          .order('exception_date', { ascending: true })
          .order('id', { ascending: true })
          .range(start, start + HOUR_EXCEPTION_PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as HourException[];
        rows.push(...page);
        if (page.length < HOUR_EXCEPTION_PAGE_SIZE) return rows;
      }
    },
    enabled: !!restaurantId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  return {
    exceptions: data ?? NO_EXCEPTIONS,
    loading: isLoading,
    error,
    refetch,
  };
}

export interface UpdateHourExceptionInput {
  id: string;
  form: HourExceptionForm;
}

/** Create, update, and delete hour exceptions. Each one shows a toast. */
export function useHourExceptionMutations(restaurantId: string | null | undefined) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const onSuccess = (title: string) => () => {
    void queryClient.invalidateQueries({ queryKey: ['hour-exceptions', restaurantId] });
    toast({ title });
  };

  const onError = (error: unknown) => {
    toast({
      title: 'Hour exception not saved',
      description: hourExceptionErrorMessage(error),
      variant: 'destructive',
    });
  };

  const requireRestaurant = (): string => {
    if (!restaurantId) throw new Error('No restaurant selected');
    return restaurantId;
  };

  const create = useMutation({
    mutationFn: async (form: HourExceptionForm) => {
      const rid = requireRestaurant();
      // created_by is not sent: the column default sets it.
      const { data, error } = await supabase
        .from('restaurant_hour_exceptions')
        .insert({ restaurant_id: rid, ...toHourExceptionPayload(form) })
        .select(HOUR_EXCEPTION_COLUMNS)
        .single();
      if (error) throw error;
      return data as HourException;
    },
    onSuccess: onSuccess('Hour exception added'),
    onError,
  });

  const update = useMutation({
    mutationFn: async ({ id, form }: UpdateHourExceptionInput) => {
      const rid = requireRestaurant();
      const { data, error } = await supabase
        .from('restaurant_hour_exceptions')
        .update(toHourExceptionPayload(form))
        .eq('id', id)
        .eq('restaurant_id', rid)
        .select(HOUR_EXCEPTION_COLUMNS)
        .single();
      if (error) throw error;
      return data as HourException;
    },
    onSuccess: onSuccess('Hour exception updated'),
    onError,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const rid = requireRestaurant();
      const { data, error } = await supabase
        .from('restaurant_hour_exceptions')
        .delete()
        .eq('id', id)
        .eq('restaurant_id', rid)
        .select('id');
      if (error) throw error;
      // RLS can filter the row out. Then DELETE affects 0 rows and returns no error.
      if (!data || data.length !== 1) throw new Error('The hour exception was not deleted');
    },
    onSuccess: onSuccess('Hour exception deleted'),
    onError,
  });

  return { create, update, remove };
}
