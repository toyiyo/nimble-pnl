import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { useToast } from '@/hooks/use-toast';

import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import type { ExportLayout } from '@/lib/accounting/exportLayout';
import type { SegmentKind } from '@/lib/accounting/segmentSetup';
import { pivotSegmentRows, type SegmentExportRow, type SegmentStatementData } from '@/lib/accounting/segmentStatement';

export { SEGMENT_KIND_LABELS, segmentKind, type SegmentKind } from '@/lib/accounting/segmentSetup';

export interface LedgerSegment {
  id: string;
  kind: SegmentKind;
  name: string;
  sort_order: number;
  is_active: boolean;
  created_at: string;
}

export interface SegmentCandidate {
  match_type: 'item' | 'category';
  match_value: string;
  label: string;
  pos_category: string | null;
  sale_count: number;
  /** The best sellers of a category. A category can have no name. */
  example_items: string[] | null;
  is_set: boolean;
  segment_id: string | null;
  /** The choice counts for this register, or for all registers. null: no choice. */
  applies_to: 'register' | 'all' | null;
  /** A choice for all registers exists. It counts again when the choice for this register goes away. */
  has_all_choice: boolean;
}

export interface SegmentAccount {
  id: string;
  account_code: string;
  account_name: string;
  is_active: boolean;
  default_segment_id: string | null;
  shared_segment_id: string | null;
  /** null: the account type and subtype decide the section. */
  report_section: string | null;
}

export interface SegmentRule {
  id: string;
  rule_name: string;
  segment_id: string | null;
}

export interface ExportLayoutRecord {
  id: string;
  name: string;
  /** The brand of this chart of lines. null: one layout for all columns. */
  segment_id: string | null;
  definition: ExportLayout;
}

export interface FranchiseExport {
  layouts: { name: string; segment_name: string; statement: SegmentStatementData }[];
  reconciliation: SegmentStatementData;
}

export interface TransactionSegment {
  account_id: string;
  account_name: string;
  segment_id: string | null;
  segment_name: string | null;
  is_user_choice: boolean;
}

export const STALE_TIME = 30_000;
const PNL_TYPES = ['revenue', 'cogs', 'expense'] as const;
export const ROOT = 'ledger-segments';

/** Row level security hides a row that the user cannot change. That gives no error, only no row. */
function assertChanged(rows: unknown[] | null): void {
  if (!rows || rows.length === 0) throw new Error('You cannot change this setting.');
}

/** The parts of the cache that a change makes old. A setting does not change a posted entry. */
type CachePart =
  | 'list' | 'items' | 'registers' | 'banks' | 'costs' | 'accounts' | 'rules' | 'setup'
  | 'transaction' | 'preview' | 'statement' | 'layouts';

export function useSegmentMutation<TInput, TResult>(
  mutationFn: (input: TInput) => Promise<TResult>, failTitle: string, stale: readonly CachePart[],
) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn,
    onSettled: () => Promise.all(stale.map(async (part) => {
      // A read that started before the change must not store its old result.
      await queryClient.cancelQueries({ queryKey: [ROOT, part] });
      await queryClient.invalidateQueries({ queryKey: [ROOT, part] });
    })),
    onError: (error: Error) => toast({ title: failTitle, description: error.message, variant: 'destructive' }),
  });
}

// ---- the brands -----------------------------------------------------------

export function useLedgerSegments(restaurantId: string | null | undefined): UseQueryResult<LedgerSegment[]> {
  return useQuery({
    queryKey: [ROOT, 'list', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ledger_segments')
        .select('id, kind, name, sort_order, is_active, created_at')
        .eq('restaurant_id', restaurantId!)
        .order('sort_order')
        .order('name');
      if (error) throw error;
      return data as LedgerSegment[];
    },
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
  });
}

type SegmentInput =
  | Pick<LedgerSegment, 'name' | 'kind' | 'sort_order'>
  | ({ id: string } & Partial<Pick<LedgerSegment, 'name' | 'is_active'>>);

export function useSaveSegment(restaurantId: string) {
  return useSegmentMutation(async (segment: SegmentInput) => {
    if ('id' in segment) {
      const { id, ...values } = segment;
      const { data, error } = await supabase.from('ledger_segments')
        .update({ ...values, updated_at: new Date().toISOString() })
        .eq('id', id).eq('restaurant_id', restaurantId).select('id');
      if (error) throw error;
      assertChanged(data);
      return;
    }
    const { error } = await supabase.from('ledger_segments')
      .insert({ ...segment, restaurant_id: restaurantId });
    if (error) throw error;
  }, 'Could not save', ['list', 'statement', 'costs', 'preview']);
}

export function useDeleteSegment(restaurantId: string) {
  return useSegmentMutation(async (id: string) => {
    const { data, error } = await supabase.from('ledger_segments')
      .delete().eq('id', id).eq('restaurant_id', restaurantId).select('id');
    if (error?.code === '23503') throw new Error('This name has entries or choices. Turn it off instead.');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not delete', ['list', 'statement', 'costs', 'preview']);
}

export function useSetSegmentKind(restaurantId: string) {
  return useSegmentMutation(async (kind: SegmentKind) => {
    const { data, error } = await supabase.from('ledger_segments')
      .update({ kind, updated_at: new Date().toISOString() }).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not save', ['list']);
}

// ---- where a brand comes from ---------------------------------------------

/** The categories and items of one register. '' is all registers. */
export function useSegmentCandidates(restaurantId: string, posSystem: string, search: string, limit: number) {
  return useQuery({
    queryKey: [ROOT, 'items', restaurantId, posSystem, search, limit],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_segment_register_items', {
        p_restaurant_id: restaurantId, p_pos_system: posSystem, p_search: search, p_limit: limit,
      });
      if (error) throw error;
      return data as SegmentCandidate[];
    },
    staleTime: STALE_TIME,
    // Keep the old rows while a new search loads, but not the rows of a different register.
    placeholderData: (previous, query) => (query?.queryKey[3] === posSystem ? previous : undefined),
  });
}

interface ItemKey {
  restaurant_id: string;
  match_type: 'item' | 'category' | 'register';
  match_value: string;
  pos_system: string;
}

export async function saveItemSegment(key: ItemKey, segmentId: string | null): Promise<void> {
  const { error } = await supabase.from('ledger_segment_items').upsert(
    { ...key, segment_id: segmentId, updated_at: new Date().toISOString() },
    { onConflict: 'restaurant_id,match_type,match_value,pos_system' },
  );
  if (error) throw error;
}

/** segmentId undefined deletes the row. null means Shared. posSystem '' is all registers. */
export function useSetItemSegment(restaurantId: string, posSystem = '') {
  return useSegmentMutation(
    async ({ item, segmentId }: {
      item: Pick<SegmentCandidate, 'match_type' | 'match_value'>; segmentId: string | null | undefined;
    }) => {
      const key = { restaurant_id: restaurantId, match_type: item.match_type, match_value: item.match_value, pos_system: posSystem };
      if (segmentId === undefined) {
        const { error } = await supabase.from('ledger_segment_items').delete().match(key);
        if (error) throw error;
        return;
      }
      await saveItemSegment(key, segmentId);
    }, 'Could not save the register item', ['items', 'registers', 'preview'],
  );
}

export function useSegmentAccounts(restaurantId: string) {
  return useQuery({
    queryKey: [ROOT, 'accounts', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.from('chart_of_accounts')
        .select('id, account_code, account_name, is_active, default_segment_id, shared_segment_id, report_section')
        .eq('restaurant_id', restaurantId).in('account_type', [...PNL_TYPES])
        .order('account_code');
      if (error) throw error;
      return data as SegmentAccount[];
    },
    staleTime: STALE_TIME,
  });
}

type AccountSettings = Pick<SegmentAccount, 'default_segment_id' | 'shared_segment_id' | 'report_section'>;

export function useSetAccountSegment(restaurantId: string) {
  const queryClient = useQueryClient();
  return useSegmentMutation(async ({ id, ...values }: { id: string } & Partial<AccountSettings>) => {
    const { data, error } = await supabase.from('chart_of_accounts')
      .update(values).eq('id', id).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
    // The section also moves the account on the statements of package 3.
    if ('report_section' in values) void queryClient.invalidateQueries({ queryKey: ['balance-sheet', restaurantId] });
  }, 'Could not save the account', ['accounts', 'preview', 'statement']);
}

export function useSegmentRules(restaurantId: string) {
  return useQuery({
    queryKey: [ROOT, 'rules', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.from('categorization_rules')
        .select('id, rule_name, segment_id')
        .eq('restaurant_id', restaurantId).eq('is_active', true)
        .order('priority', { ascending: false }).order('rule_name');
      if (error) throw error;
      return data as SegmentRule[];
    },
    staleTime: STALE_TIME,
  });
}

export async function saveRuleSegment(restaurantId: string, id: string, segmentId: string | null): Promise<void> {
  const { data, error } = await supabase.from('categorization_rules')
    .update({ segment_id: segmentId }).eq('id', id).eq('restaurant_id', restaurantId).select('id');
  if (error) throw error;
  assertChanged(data);
}

export function useSetRuleSegment(restaurantId: string) {
  return useSegmentMutation(({ id, segmentId }: { id: string; segmentId: string | null }) => (
    saveRuleSegment(restaurantId, id, segmentId)
  ), 'Could not save the rule', ['rules', 'costs', 'preview']);
}

// ---- posted entries --------------------------------------------------------

export function useTransactionSegments(restaurantId: string | undefined, transactionId: string, enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'transaction', restaurantId, transactionId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_transaction_segments', {
        p_restaurant_id: restaurantId!, p_transaction_ids: [transactionId],
      });
      if (error) throw error;
      return data as TransactionSegment[];
    },
    enabled: enabled && !!restaurantId,
    // A categorization elsewhere posts a new entry, so each open reads again.
    staleTime: 0,
  });
}

/** segmentId undefined goes back to the rules. null means Shared. */
export function useSetTransactionSegment(transactionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ accountId, segmentId }: { accountId: string | null; segmentId: string | null | undefined }) => {
      const { error } = await supabase.rpc('set_transaction_segment', {
        p_transaction_id: transactionId,
        p_account_id: accountId ?? undefined,
        p_segment_id: segmentId ?? undefined,
        p_clear: segmentId === undefined,
      });
      if (error) throw new Error(error.code === 'LG002' ? 'This month is closed. Open the month first.' : error.message);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [ROOT] }),
  });
}

// ---- the report and the export ---------------------------------------------

export function useSegmentStatement(restaurantId: string, start: string, end: string, layoutId: string | null) {
  return useQuery<SegmentStatementData>({
    queryKey: [ROOT, 'statement', restaurantId, start, end, layoutId],
    queryFn: async () => {
      // One JSON value: the row limit of the API cannot cut the report.
      const { data, error } = await supabase
        .rpc('get_segment_export_json', { p_restaurant_id: restaurantId, p_start: start, p_end: end, p_layout_id: layoutId ?? undefined });
      if (error) throw error;
      return pivotSegmentRows((data ?? []) as unknown as SegmentExportRow[]);
    },
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

export function useExportLayouts(restaurantId: string) {
  return useQuery({
    queryKey: [ROOT, 'layouts', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.from('ledger_export_layouts')
        .select('id, name, segment_id, definition').eq('restaurant_id', restaurantId).order('name');
      if (error) throw error;
      return data as unknown as ExportLayoutRecord[];
    },
    staleTime: STALE_TIME,
  });
}

export async function fetchFranchiseExport(restaurantId: string, start: string, end: string): Promise<FranchiseExport> {
  const { data, error } = await supabase.rpc('get_franchise_export', {
    p_restaurant_id: restaurantId, p_start: start, p_end: end,
  });
  if (error) throw error;
  const result = data as unknown as {
    layouts: { name: string; segment_name: string; rows: SegmentExportRow[] }[];
    reconciliation: SegmentExportRow[];
  };
  return {
    layouts: result.layouts.map(({ rows, ...layout }) => ({ ...layout, statement: pivotSegmentRows(rows) })),
    reconciliation: pivotSegmentRows(result.reconciliation),
  };
}

export async function fetchDefaultLayout(): Promise<ExportLayout> {
  const { data, error } = await supabase.rpc('ledger_default_export_layout');
  if (error) throw error;
  return data as unknown as ExportLayout;
}

interface LayoutInput {
  id: string | null;
  name: string;
  segmentId: string | null;
  definition: ExportLayout;
}

export function useSaveExportLayout(restaurantId: string) {
  return useSegmentMutation(async ({ id, name, segmentId, definition }: LayoutInput) => {
    const json = definition as unknown as Json;
    const { data: problem, error: checkError } = await supabase.rpc('ledger_export_layout_error', { p_definition: json });
    if (checkError) throw checkError;
    if (problem) throw new Error(problem);
    const values = { name: name.trim(), segment_id: segmentId, definition: json, updated_at: new Date().toISOString() };
    const { data, error } = id
      ? await supabase.from('ledger_export_layouts').update(values).eq('id', id).eq('restaurant_id', restaurantId).select('id')
      : await supabase.from('ledger_export_layouts').insert({ ...values, restaurant_id: restaurantId }).select('id');
    if (error?.code === '23505') throw new Error('This name or this brand already has a layout.');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not save the layout', ['layouts', 'statement']);
}

export function useDeleteExportLayout(restaurantId: string) {
  return useSegmentMutation(async (id: string) => {
    const { data, error } = await supabase.from('ledger_export_layouts')
      .delete().eq('id', id).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not delete the layout', ['layouts', 'statement']);
}
