import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { invalidateLedger, ledgerRpc } from '@/hooks/useJournalEntries';
import { supabase } from '@/integrations/supabase/client';
import type { PostLine } from '@/lib/journalEntryDraft';
import type { Json } from '@/integrations/supabase/types';

export interface OpeningOverlap {
  entry_count: number;
  /** It names the exact entries. Null means that there are none. */
  fingerprint: string | null;
  first_date: string | null;
  last_date: string | null;
  accounts: { account_id: string; account_code: string; account_name: string; debit: number; credit: number }[];
}

export interface OpeningResult {
  /** `overlap` means that nothing was posted. The user must read the overlap first. */
  status: 'posted' | 'replaced' | 'unchanged' | 'overlap';
  journal_entry_id: string | null;
  overlap: OpeningOverlap;
}

export interface CurrentOpening {
  id: string;
  entry_date: string;
  /** False for the old single number, which a trial balance replaces. */
  isTrialBalance: boolean;
  lines: PostLine[];
}

export function useCurrentOpening(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['opening-balance', restaurantId],
    queryFn: async (): Promise<CurrentOpening | null> => {
      const { data, error } = await supabase
        .from('journal_entries')
        .select('id, entry_date, reference_key, journal_entry_lines(account_id, debit_amount, credit_amount, description)')
        .eq('restaurant_id', restaurantId!)
        .eq('reference_type', 'opening_balance')
        .is('reversed_by_entry_id', null)
        .is('reverses_entry_id', null)
        .order('reference_key', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data && {
        id: data.id,
        entry_date: data.entry_date,
        isTrialBalance: data.reference_key === 'opening',
        lines: data.journal_entry_lines.map((line) => ({
          account_id: line.account_id, debit: line.debit_amount, credit: line.credit_amount, description: line.description,
        })),
      };
    },
    enabled: !!restaurantId,
    staleTime: 30_000,
  });
}

/** The entries on or before the date. The opening balances already contain them. */
export function useOpeningOverlap(restaurantId: string | undefined, date: string) {
  return useQuery({
    queryKey: ['opening-overlap', restaurantId, date],
    queryFn: () => ledgerRpc<OpeningOverlap>(supabase.rpc('get_opening_balance_overlap', { p_restaurant_id: restaurantId!, p_opening_date: date })),
    enabled: !!restaurantId && !!date,
    staleTime: 30_000,
  });
}

export function usePostOpeningBalances(restaurantId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ date, lines, overlapSeen, fromFile }: { date: string; lines: PostLine[]; overlapSeen: string | null; fromFile: boolean }) =>
      ledgerRpc<OpeningResult>(supabase.rpc('post_opening_balances', {
        p_restaurant_id: restaurantId!,
        p_opening_date: date,
        p_lines: lines as unknown as Json,
        ...(overlapSeen ? { p_overlap_seen: overlapSeen } : {}),
        p_source: fromFile ? 'import' : 'user',
      })),
    onSettled: () => invalidateLedger(queryClient),
  });
}
