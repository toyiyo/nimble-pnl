import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';

type CheckRow = Database['public']['Functions']['get_ledger_check']['Returns'][number];

export type LedgerIssue =
  | 'no_entry'
  | 'bank_line_gone'
  | 'not_balanced'
  | 'more_than_one_entry'
  | 'entry_without_category'
  | 'category_differs'
  | 'automatic_adjustment';

export type LedgerRepairAction = 'post' | 'replace' | 'reverse' | 'closed_month' | 'needs_person';

export interface LedgerCheckRow {
  key: string;
  issue: LedgerIssue;
  entryDate: string;
  amount: number;
  description: string;
  /** What the repair does with this row. NULL when the preview did not include it. */
  action: LedgerRepairAction | null;
}

/** The limit of repair_ledger. The report can be longer than the preview. */
const PREVIEW_LIMIT = 500;
const PAGE_SIZE = 1000;

const targetOf = (row: { bank_transaction_id: string | null; journal_entry_id: string | null }) =>
  row.bank_transaction_id ?? row.journal_entry_id ?? '';

/**
 * The ledger check and the repair preview. Both only read. No code in the app
 * runs the repair: the owner reads this report first.
 */
export function useLedgerCheck(restaurantId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['ledger-check', restaurantId],
    enabled: enabled && !!restaurantId,
    staleTime: 30000,
    queryFn: async (): Promise<LedgerCheckRow[]> => {
      if (!restaurantId) throw new Error('Restaurant ID required');

      // The API returns a maximum of 1,000 rows for each call.
      const rows: CheckRow[] = [];
      for (;;) {
        const { data, error } = await supabase
          .rpc('get_ledger_check', { p_restaurant_id: restaurantId })
          .range(rows.length, rows.length + PAGE_SIZE - 1);
        if (error) throw error;
        rows.push(...(data ?? []));
        if ((data ?? []).length < PAGE_SIZE) break;
      }
      if (rows.length === 0) return [];

      const { data: preview, error: previewError } = await supabase.rpc('repair_ledger', {
        p_restaurant_id: restaurantId,
        p_rows: rows.slice(0, PREVIEW_LIMIT).map(({ issue, bank_transaction_id, journal_entry_id }) => ({
          issue, bank_transaction_id, journal_entry_id,
        })),
        p_confirm: false,
      });
      if (previewError) throw previewError;
      const actions = new Map((preview ?? []).map((row) => [targetOf(row), row.action as LedgerRepairAction]));

      return rows.map((row) => ({
        key: `${row.issue}:${row.bank_transaction_id ?? ''}:${row.journal_entry_id ?? ''}`,
        issue: row.issue as LedgerIssue,
        entryDate: row.entry_date,
        amount: Number(row.amount),
        description: row.description,
        action: actions.get(targetOf(row)) ?? null,
      }));
    },
  });
}
