import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { invalidateLedger, ledgerRpc } from '@/hooks/useJournalEntries';
import { supabase } from '@/integrations/supabase/client';
import type { PostLine } from '@/lib/journalEntryDraft';
import type { Json } from '@/integrations/supabase/types';

export type RecurringFrequency = 'monthly' | 'quarterly' | 'yearly';

export interface RecurringEntry {
  id: string;
  memo: string;
  lines: PostLine[];
  frequency: RecurringFrequency;
  start_date: string;
  end_date: string | null;
  auto_post: boolean;
  is_active: boolean;
}

/** One waiting occurrence. `version` stops an approval of content that changed. */
export interface LedgerOccurrence {
  id: string;
  reference_type: string;
  entry_date: string;
  description: string;
  lines: PostLine[];
  status: 'pending' | 'blocked';
  reason: string | null;
  version: number;
}

export interface OccurrenceResult {
  status: 'posted' | 'pending' | 'blocked' | 'skipped';
  journal_entry_id: string | null;
  reason: string | null;
}

export function useRecurringEntries(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['recurring-entries', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('recurring_journal_entries')
        .select('id, memo, lines, frequency, start_date, end_date, auto_post, is_active')
        .eq('restaurant_id', restaurantId!)
        .order('is_active', { ascending: false })
        .order('memo')
        .order('id');
      if (error) throw error;
      return (data ?? []) as unknown as RecurringEntry[];
    },
    enabled: !!restaurantId,
    staleTime: 30_000,
  });
}

/** The occurrences that wait for a person, of each package. The oldest is first. */
export function useOpenOccurrences(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['ledger-occurrences', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ledger_occurrences')
        .select('id, reference_type, entry_date, description, lines, status, reason, version')
        .eq('restaurant_id', restaurantId!)
        .in('status', ['pending', 'blocked'])
        .order('entry_date')
        .order('id')
        .limit(100);
      if (error) throw error;
      return (data ?? []) as unknown as LedgerOccurrence[];
    },
    enabled: !!restaurantId,
    staleTime: 30_000,
  });
}

export function useSaveRecurringEntry(restaurantId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (entry: RecurringEntry) =>
      ledgerRpc<string>(supabase.rpc('save_recurring_journal_entry', {
        p_restaurant_id: restaurantId!,
        p_template_id: entry.id,
        p_memo: entry.memo,
        p_lines: entry.lines as unknown as Json,
        p_frequency: entry.frequency,
        p_start_date: entry.start_date,
        ...(entry.end_date ? { p_end_date: entry.end_date } : {}),
        p_auto_post: entry.auto_post,
        p_is_active: entry.is_active,
      })),
    onSettled: () => invalidateLedger(queryClient),
  });
}

export function useApproveOccurrence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, version, entryDate }: { id: string; version: number; entryDate?: string }) =>
      ledgerRpc<OccurrenceResult>(supabase.rpc('approve_ledger_occurrence', {
        p_occurrence_id: id, p_version: version, ...(entryDate ? { p_entry_date: entryDate } : {}),
      })),
    onSettled: () => invalidateLedger(queryClient),
  });
}

export function useSkipOccurrence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, version, reason }: { id: string; version: number; reason: string }) =>
      ledgerRpc<OccurrenceResult>(supabase.rpc('skip_ledger_occurrence', { p_occurrence_id: id, p_version: version, p_reason: reason })),
    onSettled: () => invalidateLedger(queryClient),
  });
}
