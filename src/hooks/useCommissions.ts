import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { stableStringify } from '@/utils/tipSettingsSync';

/** The rate types of a commission rule (design D1). `off` ends a rule. */
export type CommissionRateType = 'flat' | 'percent' | 'off';

/** One version of a commission rule, as the Items tab reads it. */
export interface CommissionRule {
  id: string;
  item_name: string;
  item_key: string | null;
  rate_type: CommissionRateType;
  rate: number;
  effective_from: string;
}

/** A rule that the preview sends to `get_commission_lines` (D3). */
export interface PreviewRule {
  item_name: string;
  rate_type: CommissionRateType;
  rate: number;
}

/** A rule version that "Turn on commissions" or the rule dialog saves. */
export interface CommissionRuleInput extends PreviewRule {
  effective_from: string;
}

/** One link version that a People row or step 2 saves (D2). */
export interface PosLinkInput {
  pos_employee_id: string;
  pos_employee_name: string | null;
  employee_id: string | null;
  earns_commission: boolean;
  effective_from: string;
}

export type CommissionLineStatus = 'paid' | 'unmatched' | 'excluded' | 'unknown_login';

export interface CommissionLine {
  business_date: string;
  pos_employee_id: string | null;
  pos_employee_name: string | null;
  employee_id: string | null;
  status: CommissionLineStatus;
  item_name: string;
  quantity: number;
  net_sales: number;
  commission_cents: number;
}

/** The result of `get_commission_lines` (D3). */
export interface CommissionLinesResult {
  enabled: boolean;
  focus_connected: boolean;
  focus_item_feed: boolean;
  lines: CommissionLine[];
  totals: {
    paid_cents: number;
    unmatched_cents: number;
    excluded_cents: number;
    unknown_login_cents: number;
  };
}

/** One entry of `list_pos_logins` (D4). */
export interface PosLogin {
  pos_employee_id: string;
  pos_employee_name: string | null;
  line_count: number;
  last_sale_date: string | null;
  employee_id: string | null;
  earns_commission: boolean | null;
  effective_from: string | null;
}

/** One entry of `list_commission_item_candidates` (D5). */
export interface CommissionItemCandidate {
  item_name: string;
  quantity: number;
  net_sales: number;
}

const STALE_TIME = 30000;

/** All commission query keys sit under `['commissions', restaurantId]` (D9). */
export const commissionKeys = {
  all: (restaurantId: string | undefined) => ['commissions', restaurantId] as const,
  rules: (restaurantId: string | undefined) => ['commissions', restaurantId, 'rules'] as const,
  logins: (restaurantId: string | undefined, since: string, itemNames?: string[]) =>
    ['commissions', restaurantId, 'logins', since, itemNames ?? null] as const,
  lines: (restaurantId: string | undefined, start: string, end: string) =>
    ['commissions', restaurantId, 'lines', start, end] as const,
  preview: (restaurantId: string | undefined, start: string, end: string, rules: PreviewRule[]) =>
    ['commissions', restaurantId, 'preview', start, end, stableStringify(rules)] as const,
  candidates: (restaurantId: string | undefined, since: string, search: string) =>
    ['commissions', restaurantId, 'candidates', since, search] as const,
  enabled: (restaurantId: string | undefined) => ['commissions', restaurantId, 'enabled'] as const,
};

async function callRpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  // The generated RPC union does not accept a dynamic name, so cast once here.
  // Bind the method: supabase.rpc reads `this.rest`, so a bare call fails.
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    name: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }>;
  const { data, error } = await rpc(fn, args);
  if (error) throw error;
  return data as T;
}

export function useCommissionRules(restaurantId: string | undefined) {
  return useQuery({
    queryKey: commissionKeys.rules(restaurantId),
    queryFn: async (): Promise<CommissionRule[]> => {
      const { data, error } = await supabase
        .from('commission_rules')
        .select('id, item_name, item_key, rate_type, rate, effective_from')
        .eq('restaurant_id', restaurantId as string)
        .order('item_name', { ascending: true })
        .order('effective_from', { ascending: false });
      if (error) throw error;
      return (data ?? []) as CommissionRule[];
    },
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

export function usePosLogins(
  restaurantId: string | undefined,
  since: string,
  itemNames?: string[],
) {
  return useQuery({
    queryKey: commissionKeys.logins(restaurantId, since, itemNames),
    queryFn: () =>
      callRpc<PosLogin[]>('list_pos_logins', {
        p_restaurant_id: restaurantId,
        p_since: since,
        ...(itemNames ? { p_item_names: itemNames } : {}),
      }),
    enabled: !!restaurantId && !!since,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

export function useCommissionLines(restaurantId: string | undefined, start: string, end: string) {
  return useQuery({
    queryKey: commissionKeys.lines(restaurantId, start, end),
    queryFn: () =>
      callRpc<CommissionLinesResult>('get_commission_lines', {
        p_restaurant_id: restaurantId,
        p_start: start,
        p_end: end,
      }),
    enabled: !!restaurantId && !!start && !!end,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

/** The step 3 payout preview. It runs only when step 3 is open (D9). */
export function useCommissionPreview(
  restaurantId: string | undefined,
  start: string,
  end: string,
  rules: PreviewRule[],
  open: boolean,
) {
  return useQuery({
    queryKey: commissionKeys.preview(restaurantId, start, end, rules),
    queryFn: () =>
      callRpc<CommissionLinesResult>('get_commission_lines', {
        p_restaurant_id: restaurantId,
        p_start: start,
        p_end: end,
        p_preview_rules: rules as unknown as Json,
      }),
    enabled: open && !!restaurantId && !!start && !!end && rules.length > 0,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

/** The step 1 item search. Only a user with `edit:payroll` can call it (D5). */
export function useCommissionItemCandidates(
  restaurantId: string | undefined,
  since: string,
  search: string,
  canEdit: boolean,
) {
  const term = search.trim();
  return useQuery({
    queryKey: commissionKeys.candidates(restaurantId, since, term),
    queryFn: () =>
      callRpc<CommissionItemCandidate[]>('list_commission_item_candidates', {
        p_restaurant_id: restaurantId,
        p_since: since,
        p_search: term === '' ? null : term,
      }),
    enabled: canEdit && !!restaurantId && !!since,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

/** The staff check for the "not included" note (D7 staff path). */
export function useRestaurantHasCommissions(restaurantId: string | undefined) {
  return useQuery({
    queryKey: commissionKeys.enabled(restaurantId),
    queryFn: () =>
      callRpc<boolean>('restaurant_has_commissions', { p_restaurant_id: restaurantId }),
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });
}

function useInvalidateCommissionData(restaurantId: string | undefined) {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: commissionKeys.all(restaurantId) }),
      // This prefix also covers the staff payroll key (F18).
      queryClient.invalidateQueries({ queryKey: ['payroll', restaurantId] }),
    ]);
  };
}

/** Saves all rules in one upsert call (D9 "Turn on commissions"). */
export function useSaveCommissionRules(restaurantId: string | undefined) {
  const invalidate = useInvalidateCommissionData(restaurantId);
  return useMutation({
    mutationFn: async (rules: CommissionRuleInput[]) => {
      if (!restaurantId) throw new Error('No restaurant selected');
      const rows = rules.map((rule) => ({
        restaurant_id: restaurantId,
        item_name: rule.item_name,
        rate_type: rule.rate_type,
        rate: rule.rate,
        effective_from: rule.effective_from,
      }));
      const { error } = await supabase
        .from('commission_rules')
        .upsert(rows, { onConflict: 'restaurant_id,item_key,effective_from' });
      if (error) throw error;
    },
    onSuccess: invalidate,
  });
}

/** Saves one link version of a POS login (D2). */
export function useSavePosLink(restaurantId: string | undefined) {
  const invalidate = useInvalidateCommissionData(restaurantId);
  return useMutation({
    mutationFn: async (link: PosLinkInput) => {
      if (!restaurantId) throw new Error('No restaurant selected');
      const { error } = await supabase.from('pos_employee_links').upsert(
        {
          restaurant_id: restaurantId,
          pos_system: 'focus',
          pos_employee_id: link.pos_employee_id,
          pos_employee_name: link.pos_employee_name,
          employee_id: link.employee_id,
          earns_commission: link.earns_commission,
          effective_from: link.effective_from,
        },
        { onConflict: 'restaurant_id,pos_system,pos_employee_id,effective_from' },
      );
      if (error) throw error;
    },
    onSuccess: invalidate,
  });
}
