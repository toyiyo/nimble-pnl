import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { useToast } from '@/hooks/use-toast';

import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import type { ExportLayout } from '@/lib/accounting/exportLayout';
import { pivotSegmentRows, type SegmentExportRow, type SegmentStatementData } from '@/lib/accounting/segmentStatement';

export type SegmentKind = 'brand' | 'location' | 'department';

export interface LedgerSegment {
  id: string;
  kind: SegmentKind;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface SegmentCandidate {
  match_type: 'item' | 'category';
  match_value: string;
  label: string;
  pos_category: string | null;
  sale_count: number;
  is_set: boolean;
  segment_id: string | null;
}

export interface SegmentAccount {
  id: string;
  account_code: string;
  account_name: string;
  default_segment_id: string | null;
}

export interface SegmentRule {
  id: string;
  rule_name: string;
  segment_id: string | null;
}

export interface ExportLayoutRecord {
  id: string;
  name: string;
  definition: ExportLayout;
}

export interface TransactionSegment {
  account_id: string;
  account_name: string;
  segment_id: string | null;
  segment_name: string | null;
  is_user_choice: boolean;
}

export interface RetagResult {
  to_change: number;
  changed: number;
  remaining: number;
  closed: number;
  blocked: number;
}

const STALE_TIME = 30_000;
const RETAG_BATCH = 200;
/** A stop for the retag loop: 50 batches of 200 entries. */
const MAX_RETAG_BATCHES = 50;
const PNL_TYPES = ['revenue', 'cogs', 'expense'] as const;
const ROOT = 'ledger-segments';

export const SEGMENT_KIND_LABELS: Record<SegmentKind, { one: string; many: string }> = {
  brand: { one: 'Brand', many: 'Brands' },
  location: { one: 'Location', many: 'Locations' },
  department: { one: 'Department', many: 'Departments' },
};

/** One restaurant uses one kind. The first segment decides it. */
export function segmentKind(segments: readonly LedgerSegment[]): SegmentKind {
  return segments[0]?.kind ?? 'brand';
}

/** Row level security hides a row that the user cannot change. That gives no error, only no row. */
function assertChanged(rows: unknown[] | null): void {
  if (!rows || rows.length === 0) throw new Error('You cannot change this setting.');
}

/** Each change refreshes the settings, the report and the transactions. */
function useSegmentMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>, failTitle: string) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: [ROOT] }),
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
        .select('id, kind, name, sort_order, is_active')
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

export function useSaveSegment(restaurantId: string) {
  return useSegmentMutation(async (segment: Partial<LedgerSegment> & { id?: string }) => {
    const { id, ...values } = segment;
    if (id) {
      const { data, error } = await supabase.from('ledger_segments')
        .update({ ...values, updated_at: new Date().toISOString() })
        .eq('id', id).eq('restaurant_id', restaurantId).select('id');
      if (error) throw error;
      assertChanged(data);
      return;
    }
    const { error } = await supabase.from('ledger_segments')
      .insert({ ...values, name: values.name ?? '', restaurant_id: restaurantId });
    if (error) throw error;
  }, 'Could not save');
}

export function useSetSegmentKind(restaurantId: string) {
  return useSegmentMutation(async (kind: SegmentKind) => {
    const { data, error } = await supabase.from('ledger_segments')
      .update({ kind, updated_at: new Date().toISOString() }).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not save');
}

// ---- where a brand comes from ---------------------------------------------

export function useSegmentCandidates(restaurantId: string, search: string) {
  return useQuery({
    queryKey: [ROOT, 'items', restaurantId, search],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_segment_pos_candidates', {
        p_restaurant_id: restaurantId, p_search: search,
      });
      if (error) throw error;
      return data as SegmentCandidate[];
    },
    staleTime: STALE_TIME,
  });
}

/** segmentId undefined deletes the row. null means Shared. */
export function useSetItemSegment(restaurantId: string) {
  return useSegmentMutation(
    async ({ item, segmentId }: { item: SegmentCandidate; segmentId: string | null | undefined }) => {
      const key = { restaurant_id: restaurantId, match_type: item.match_type, match_value: item.match_value, pos_system: '' };
      if (segmentId === undefined) {
        const { error } = await supabase.from('ledger_segment_items').delete().match(key);
        if (error) throw error;
        return;
      }
      const { error } = await supabase.from('ledger_segment_items').upsert(
        { ...key, segment_id: segmentId, updated_at: new Date().toISOString() },
        { onConflict: 'restaurant_id,match_type,match_value,pos_system' },
      );
      if (error) throw error;
    }, 'Could not save the register item',
  );
}

export function useSegmentAccounts(restaurantId: string) {
  return useQuery({
    queryKey: [ROOT, 'accounts', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.from('chart_of_accounts')
        .select('id, account_code, account_name, default_segment_id')
        .eq('restaurant_id', restaurantId).eq('is_active', true).in('account_type', [...PNL_TYPES])
        .order('account_code');
      if (error) throw error;
      return data as SegmentAccount[];
    },
    staleTime: STALE_TIME,
  });
}

export function useSetAccountSegment(restaurantId: string) {
  return useSegmentMutation(async ({ id, segmentId }: { id: string; segmentId: string | null }) => {
    const { data, error } = await supabase.from('chart_of_accounts')
      .update({ default_segment_id: segmentId }).eq('id', id).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not save the account');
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

export function useSetRuleSegment(restaurantId: string) {
  return useSegmentMutation(async ({ id, segmentId }: { id: string; segmentId: string | null }) => {
    const { data, error } = await supabase.from('categorization_rules')
      .update({ segment_id: segmentId }).eq('id', id).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not save the rule');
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

async function callRetag(restaurantId: string, start: string, end: string, confirm: boolean): Promise<RetagResult> {
  const { data, error } = await supabase.rpc('retag_ledger_segments', {
    p_restaurant_id: restaurantId, p_start: start, p_end: end, p_confirm: confirm, p_limit: RETAG_BATCH,
  });
  if (error) throw error;
  return data as unknown as RetagResult;
}

export function useRetagPreview(restaurantId: string, start: string, end: string) {
  return useQuery({
    queryKey: [ROOT, 'retag', restaurantId, start, end],
    queryFn: () => callRetag(restaurantId, start, end, false),
    staleTime: STALE_TIME,
  });
}

export function useRetag(restaurantId: string, start: string, end: string) {
  return useSegmentMutation(async () => {
    let changed = 0;
    for (let batch = 0; batch < MAX_RETAG_BATCHES; batch += 1) {
      const result = await callRetag(restaurantId, start, end, true);
      changed += result.changed;
      if (result.remaining === 0) break;
    }
    return changed;
  }, 'Could not change the past entries');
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
        .select('id, name, definition').eq('restaurant_id', restaurantId).order('name');
      if (error) throw error;
      return data as unknown as ExportLayoutRecord[];
    },
    staleTime: STALE_TIME,
  });
}

export async function fetchDefaultLayout(): Promise<ExportLayout> {
  const { data, error } = await supabase.rpc('ledger_default_export_layout');
  if (error) throw error;
  return data as unknown as ExportLayout;
}

export function useSaveExportLayout(restaurantId: string) {
  return useSegmentMutation(async ({ id, name, definition }: { id: string | null; name: string; definition: ExportLayout }) => {
    const json = definition as unknown as Json;
    const { data: problem, error: checkError } = await supabase.rpc('ledger_export_layout_error', { p_definition: json });
    if (checkError) throw checkError;
    if (problem) throw new Error(problem);
    const values = { name: name.trim(), definition: json, updated_at: new Date().toISOString() };
    const { data, error } = id
      ? await supabase.from('ledger_export_layouts').update(values).eq('id', id).eq('restaurant_id', restaurantId).select('id')
      : await supabase.from('ledger_export_layouts').insert({ ...values, restaurant_id: restaurantId }).select('id');
    if (error) throw error;
    assertChanged(data);
    return data![0].id;
  }, 'Could not save the layout');
}

export function useDeleteExportLayout(restaurantId: string) {
  return useSegmentMutation(async (id: string) => {
    const { data, error } = await supabase.from('ledger_export_layouts')
      .delete().eq('id', id).eq('restaurant_id', restaurantId).select('id');
    if (error) throw error;
    assertChanged(data);
  }, 'Could not delete the layout');
}
