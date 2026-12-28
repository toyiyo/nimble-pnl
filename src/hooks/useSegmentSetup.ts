import { useQuery, useQueryClient } from '@tanstack/react-query';

import { saveItemSegment, saveRuleSegment, ROOT, STALE_TIME, useSegmentMutation } from '@/hooks/useLedgerSegments';

import { supabase } from '@/integrations/supabase/client';
import { monthRanges, weekRanges, type DateRange } from '@/lib/accounting/monthRanges';
import type { SetupStepId } from '@/lib/accounting/segmentSetup';

/** The answers of the setup guide: registers, bank accounts, payees and past entries. */

export interface SegmentRegister {
  pos_system: string;
  sale_count: number;
  exception_count: number;
  /** false: the owner did not answer. With is_set and no segment_id, the register sells more than one. */
  is_set: boolean;
  segment_id: string | null;
  /** Sales Posting puts the sales of this register in the books. */
  is_in_books: boolean;
}

export interface SegmentBankAccount {
  connected_bank_id: string;
  label: string;
  is_connected: boolean;
  line_count: number;
  is_set: boolean;
  segment_id: string | null;
  money_in_only: boolean;
}

export interface SegmentCost {
  source: 'payee' | 'rule';
  source_key: string;
  label: string;
  line_count: number;
  money_in: number;
  money_out: number;
  is_set: boolean;
  segment_id: string | null;
  suggested_segment_id: string | null;
  can_edit: boolean;
}

export interface ChangeCount {
  to_change: number;
  closed: number;
  blocked: number;
}

export interface PreviewColumn {
  segment_id: string | null;
  name: string;
  type: 'segment' | 'shared' | 'total';
  sales_now: number;
  sales_after: number;
  costs_now: number;
  costs_after: number;
}

export interface MonthPreview {
  /** YYYY-MM-DD, the first day in this month */
  start: string;
  bank: ChangeCount;
  sales: ChangeCount;
  columns: PreviewColumn[];
}

export interface SetupState {
  step: string;
  finished_at: string | null;
}

/** A stop for the loop of one part. One batch changes 200 bank entries, or register days for 4 seconds. */
const MAX_BATCHES = 50;

// ---- the progress -----------------------------------------------------------

export function useSetupState(restaurantId: string) {
  return useQuery({
    queryKey: [ROOT, 'setup', restaurantId],
    queryFn: async (): Promise<SetupState | null> => {
      const { data, error } = await supabase.from('ledger_segment_setup')
        .select('step, finished_at').eq('restaurant_id', restaurantId).maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: STALE_TIME,
  });
}

export function useSaveSetupState(restaurantId: string) {
  return useSegmentMutation(async ({ step, isFinished }: { step: SetupStepId; isFinished: boolean }) => {
    const now = new Date().toISOString();
    const { error } = await supabase.from('ledger_segment_setup').upsert(
      { restaurant_id: restaurantId, step, finished_at: isFinished ? now : null, updated_at: now },
      { onConflict: 'restaurant_id' },
    );
    if (error) throw error;
  }, 'Could not save the step', ['setup']);
}

// ---- the registers ----------------------------------------------------------

export function useSegmentRegisters(restaurantId: string, enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'registers', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_segment_registers', { p_restaurant_id: restaurantId });
      if (error) throw error;
      return data as SegmentRegister[];
    },
    enabled,
    staleTime: STALE_TIME,
  });
}

/** segmentId null: the register sells more than one brand. */
export function useSetRegisterSegment(restaurantId: string) {
  return useSegmentMutation(({ posSystem, segmentId }: { posSystem: string; segmentId: string | null }) => (
    saveItemSegment({ restaurant_id: restaurantId, match_type: 'register', match_value: '*', pos_system: posSystem }, segmentId)
  ), 'Could not save the register', ['registers', 'items', 'preview']);
}

// ---- the bank accounts and the payees ---------------------------------------

export function useSegmentBankAccounts(restaurantId: string) {
  return useQuery({
    queryKey: [ROOT, 'banks', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_segment_bank_accounts', { p_restaurant_id: restaurantId });
      if (error) throw error;
      return data as SegmentBankAccount[];
    },
    staleTime: STALE_TIME,
  });
}

const BANK_SOURCE_KEY = { onConflict: 'restaurant_id,connected_bank_id,payee' };

/** segmentId undefined deletes the choice. */
export function useSetBankAccountSegment(restaurantId: string) {
  return useSegmentMutation(async ({ bankId, segmentId, moneyInOnly }: {
    bankId: string; segmentId: string | undefined; moneyInOnly: boolean;
  }) => {
    const key = { restaurant_id: restaurantId, connected_bank_id: bankId };
    const { error } = segmentId === undefined
      ? await supabase.from('ledger_segment_bank_sources').delete().match(key)
      : await supabase.from('ledger_segment_bank_sources').upsert(
        { ...key, payee: null, segment_id: segmentId, money_in_only: moneyInOnly, updated_at: new Date().toISOString() },
        BANK_SOURCE_KEY,
      );
    if (error) throw error;
  }, 'Could not save the bank account', ['banks', 'preview']);
}

export function useSegmentCosts(restaurantId: string, search: string, limit: number) {
  return useQuery({
    queryKey: [ROOT, 'costs', restaurantId, search, limit],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_segment_cost_candidates', {
        p_restaurant_id: restaurantId, p_search: search, p_limit: limit,
      });
      if (error) throw error;
      return data as SegmentCost[];
    },
    staleTime: STALE_TIME,
    placeholderData: (previous) => previous,
  });
}

/** segmentId undefined deletes the choice. null: a cost for all brands. */
export interface CostChoice {
  cost: Pick<SegmentCost, 'source' | 'source_key'>;
  segmentId: string | null | undefined;
}

/** One list of choices, so that "Use all suggestions" is one save for the user. */
export function useSetCostSegments(restaurantId: string) {
  return useSegmentMutation(async (choices: readonly CostChoice[]) => {
    const payees = choices.filter(({ cost }) => cost.source === 'payee');
    const set = payees.filter(({ segmentId }) => segmentId !== undefined);
    if (set.length > 0) {
      const { error } = await supabase.from('ledger_segment_bank_sources').upsert(
        set.map(({ cost, segmentId }) => ({
          restaurant_id: restaurantId, connected_bank_id: null, payee: cost.source_key,
          segment_id: segmentId ?? null, updated_at: new Date().toISOString(),
        })),
        BANK_SOURCE_KEY,
      );
      if (error) throw error;
    }
    for (const { cost } of payees.filter(({ segmentId }) => segmentId === undefined)) {
      const { error } = await supabase.from('ledger_segment_bank_sources')
        .delete().match({ restaurant_id: restaurantId, payee: cost.source_key });
      if (error) throw error;
    }
    for (const { cost, segmentId } of choices.filter((choice) => choice.cost.source === 'rule')) {
      await saveRuleSegment(restaurantId, cost.source_key, segmentId ?? null);
    }
  }, 'Could not save the supplier', ['costs', 'rules', 'preview']);
}

// ---- the past entries -------------------------------------------------------

/** One preview for each month. It writes nothing. The newest month is first. */
export function useSegmentPreview(restaurantId: string, start: string, end: string) {
  const queryClient = useQueryClient();
  const readMonth = (month: DateRange) => queryClient.fetchQuery({
    queryKey: [ROOT, 'preview', restaurantId, 'month', month.start, month.end],
    queryFn: async (): Promise<MonthPreview> => {
      const { data, error } = await supabase.rpc('preview_ledger_segments', {
        p_restaurant_id: restaurantId, p_start: month.start, p_end: month.end,
      });
      if (error) throw error;
      return { start: month.start, ...(data as unknown as Omit<MonthPreview, 'start'>) };
    },
    staleTime: STALE_TIME,
  });
  return useQuery({
    queryKey: [ROOT, 'preview', restaurantId, 'period', start, end],
    queryFn: async () => {
      const months: MonthPreview[] = [];
      // One month for each call: the API stops after 8 seconds. A longer period keeps the months that it has.
      for (const month of monthRanges(start, end).reverse()) months.push(await readMonth(month));
      return months;
    },
    staleTime: STALE_TIME,
    // A long period can take 30 seconds, so a window focus does not start it again.
    refetchOnWindowFocus: false,
  });
}

/** Counts of entries, not amounts. SQL makes all amounts. */
export function countChanges(months: readonly MonthPreview[]): { bank: ChangeCount; sales: ChangeCount } {
  const sum = (part: 'bank' | 'sales', key: keyof ChangeCount) => months.reduce((total, month) => total + month[part][key], 0);
  const count = (part: 'bank' | 'sales') => ({
    to_change: sum(part, 'to_change'), closed: sum(part, 'closed'), blocked: sum(part, 'blocked'),
  });
  return { bank: count('bank'), sales: count('sales') };
}

interface ApplyInput {
  start: string;
  end: string;
  onMonth?: (done: number, total: number) => void;
}

/** Post the past entries again with the brands of today. A second run changes only what is left. */
export function useApplyToPastEntries(restaurantId: string) {
  const queryClient = useQueryClient();
  return useSegmentMutation(async ({ start, end, onMonth }: ApplyInput) => {
    const changed = { bank: 0, sales: 0 };
    const months = monthRanges(start, end);
    for (const [index, month] of months.entries()) {
      onMonth?.(index, months.length);
      // The list of the register days reads each sale, so it goes one week at a time.
      const parts = [
        { part: 'bank', name: 'retag_ledger_segments', ...month } as const,
        ...weekRanges(month.start, month.end).map((week) => ({ part: 'sales', name: 'retag_sales_days', ...week }) as const),
      ];
      for (const { part, name, ...range } of parts) {
        let remaining = 1;
        for (let batch = 0; batch < MAX_BATCHES && remaining > 0; batch += 1) {
          const { data, error } = await supabase.rpc(name, {
            p_restaurant_id: restaurantId, p_start: range.start, p_end: range.end, p_confirm: true,
          });
          if (error) throw error;
          const result = data as unknown as { changed: number; remaining: number };
          changed[part] += result.changed;
          remaining = result.remaining;
        }
        if (remaining > 0) throw new Error('This month has too many entries for one run');
      }
    }
    void queryClient.invalidateQueries({ queryKey: ['sales-posting', restaurantId] });
    return changed;
  }, 'Could not change all past entries', ['preview', 'transaction', 'statement']);
}
