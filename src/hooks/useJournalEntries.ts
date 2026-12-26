import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { fetchAllRowsKeyset, keysetAfterFilter } from '../../supabase/functions/_shared/labor/fetchAllRows';
import type { PostLine } from '@/lib/journalEntryDraft';
import type { Json } from '@/integrations/supabase/types';

export const JOURNAL_PAGE_SIZE = 50;
const EXPORT_PAGE_SIZE = 500;
/** A stop for an export: 20,000 entries. */
const EXPORT_MAX_PAGES = 40;

/** The types that this page makes. The other types belong to the page of the source record. */
export const OWN_ENTRY_TYPES = ['manual_entry', 'auto_reversal', 'recurring_entry', 'opening_balance'];

export interface JournalEntryFilter {
  start: string;
  end: string;
  /** `own` shows the entries of this page. `all` shows each entry of the books. */
  scope: 'own' | 'all';
}

export interface JournalEntryLine {
  id: string;
  debit_amount: number;
  credit_amount: number;
  description: string | null;
  account: { id: string; account_code: string; account_name: string } | null;
}

export interface JournalEntry {
  id: string;
  entry_number: string;
  entry_date: string;
  description: string;
  reference_type: string | null;
  reference_id: string | null;
  total_debit: number;
  entry_source: string;
  entry_kind: string;
  reversed_by_entry_id: string | null;
  reverses_entry_id: string | null;
  lines: JournalEntryLine[];
}

const ENTRY_COLUMNS =
  'id, entry_number, entry_date, description, reference_type, reference_id, total_debit, entry_source, entry_kind, ' +
  'reversed_by_entry_id, reverses_entry_id, ' +
  'lines:journal_entry_lines(id, debit_amount, credit_amount, description, account:chart_of_accounts(id, account_code, account_name))';

/** Refresh each screen that reads the ledger. */
export function invalidateLedger(queryClient: QueryClient): void {
  for (const key of [
    'journal-entries', 'recurring-entries', 'ledger-occurrences', 'opening-balance', 'opening-overlap', 'ledger-history',
    'chart-of-accounts', 'balance-sheet', 'income-statement', 'trial-balance', 'cash-flow', 'reconciliation-boundary', 'reconciliation-check',
  ]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

/** The result of an RPC. The SQL functions of the ledger return JSON. */
export async function ledgerRpc<T>(call: PromiseLike<{ data: unknown; error: Error | null }>): Promise<T> {
  const { data, error } = await call;
  if (error) throw error;
  return data as T;
}

function entriesQuery(restaurantId: string, filter: JournalEntryFilter) {
  let query = supabase
    .from('journal_entries')
    .select(ENTRY_COLUMNS)
    .eq('restaurant_id', restaurantId)
    .gte('entry_date', filter.start)
    .lte('entry_date', filter.end);
  if (filter.scope === 'own') query = query.in('reference_type', OWN_ENTRY_TYPES);
  return query;
}

async function fetchEntries(restaurantId: string, filter: JournalEntryFilter, from: number, to: number): Promise<JournalEntry[]> {
  const { data, error } = await entriesQuery(restaurantId, filter)
    .order('entry_date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to);
  if (error) throw error;
  return (data ?? []) as unknown as JournalEntry[];
}

export function useJournalEntries(restaurantId: string | undefined, filter: JournalEntryFilter, page: number) {
  return useQuery({
    queryKey: ['journal-entries', restaurantId, filter, page],
    queryFn: async () => {
      // One extra row shows that a next page exists.
      const from = page * JOURNAL_PAGE_SIZE;
      const rows = await fetchEntries(restaurantId!, filter, from, from + JOURNAL_PAGE_SIZE);
      return { entries: rows.slice(0, JOURNAL_PAGE_SIZE), hasMore: rows.length > JOURNAL_PAGE_SIZE };
    },
    enabled: !!restaurantId,
    staleTime: 30_000,
  });
}

/** Each entry of the filter for an export, oldest first. A keyset page costs the same at each depth. */
export async function fetchAllJournalEntries(restaurantId: string, filter: JournalEntryFilter): Promise<JournalEntry[]> {
  const { rows, capped } = await fetchAllRowsKeyset<JournalEntry, 'entry_date'>(
    async (after, pageSize) => {
      let query = entriesQuery(restaurantId, filter);
      if (after) query = query.or(keysetAfterFilter('entry_date', after));
      const { data, error } = await query.order('entry_date').order('id').limit(pageSize);
      return { data: data as unknown as JournalEntry[] | null, error };
    },
    'entry_date',
    { pageSize: EXPORT_PAGE_SIZE, maxPages: EXPORT_MAX_PAGES },
  );
  if (capped) throw new Error('The period has too many entries for one file. Choose a shorter period.');
  return rows;
}

export interface NewJournalEntry {
  /** One id for each draft. A retry with the same id posts nothing. */
  requestId: string;
  date: string;
  memo: string;
  lines: PostLine[];
  autoReverse: boolean;
  /** A year-end entry of the accountant. */
  isAdjusting: boolean;
}

export interface PostedEntry {
  status: 'posted' | 'duplicate';
  journal_entry_id: string;
  auto_reversal_date: string | null;
}

export function useCreateJournalEntry(restaurantId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (entry: NewJournalEntry) =>
      ledgerRpc<PostedEntry>(supabase.rpc('create_manual_journal_entry', {
        p_restaurant_id: restaurantId!,
        p_request_id: entry.requestId,
        p_entry_date: entry.date,
        p_memo: entry.memo,
        p_lines: entry.lines as unknown as Json,
        p_auto_reverse: entry.autoReverse,
        p_entry_kind: entry.isAdjusting ? 'adjusting' : 'standard',
      })),
    // A lost reply can also mean a posted entry, so an error refreshes too.
    onSettled: () => invalidateLedger(queryClient),
  });
}

export function useReverseJournalEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ entryId, reason, closedMonthDate }: { entryId: string; reason: string; closedMonthDate?: string }) =>
      ledgerRpc<{ status: 'reversed'; reversal_ids: string[] }>(supabase.rpc('reverse_user_journal_entry', {
        p_entry_id: entryId,
        p_reason: reason,
        ...(closedMonthDate ? { p_closed_month_date: closedMonthDate } : {}),
      })),
    onSettled: () => invalidateLedger(queryClient),
  });
}

/** True when the database refused the entry because the month is closed. */
export const isClosedMonth = (error: unknown): boolean => (error as { code?: string } | null)?.code === 'LG002';

/** The text of an error for the user. The SQL functions write clear text. */
export const errorText = (error: unknown): string =>
  error && typeof error === 'object' && 'message' in error ? String(error.message) : 'The change failed. Try again.';
