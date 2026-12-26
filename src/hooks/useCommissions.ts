import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database, Json } from '@/integrations/supabase/types';

import { mergeCommissionLinesResults } from '@/lib/commissions/mergeCommissionLines';
import { CommissionSaveConflictError, seenLinkVersion, seenRuleVersion } from '@/lib/commissions/versionGuard';
import { loginKey, posLoginTag, type PosLoginIdentity, type PosSystem } from '@/lib/commissions/loginKey';
import { stableStringify } from '@/utils/tipSettingsSync';
import { asPagedRows, fetchAllRows } from '@/utils/fetchAllRows';

import { fetchCommissionWindows } from '../../supabase/functions/_shared/labor/payrollPeriod';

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
  pos_system: PosSystem;
  pos_employee_id: string;
  pos_employee_name: string | null;
  employee_id: string | null;
  earns_commission: boolean;
  effective_from: string;
}

export type CommissionLineStatus = 'paid' | 'unmatched' | 'excluded' | 'unknown_login' | 'online';

export interface CommissionLine {
  business_date: string;
  pos_system: PosSystem;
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
  /** True when the restaurant has an active Toast connection. */
  toast_connected: boolean;
  lines: CommissionLine[];
  totals: {
    paid_cents: number;
    unmatched_cents: number;
    excluded_cents: number;
    unknown_login_cents: number;
  };
}

/** One entry of `list_pos_logins` (D4). */
/** A link version of a POS login (D2). */
export interface PosLinkVersion {
  employee_id: string | null;
  earns_commission: boolean;
  effective_from: string;
}

/**
 * One entry of `list_pos_logins` (D4). `employee_id`, `earns_commission` and
 * `effective_from` are the link version in effect today, or null with no link.
 */
export interface PosLogin {
  pos_system: PosSystem;
  pos_employee_id: string;
  pos_employee_name: string | null;
  line_count: number;
  last_sale_date: string | null;
  employee_id: string | null;
  earns_commission: boolean | null;
  effective_from: string | null;
  /** The first version that starts after today. Null or missing: no scheduled change. */
  next_change?: PosLinkVersion | null;
}

/** One entry of `list_commission_item_candidates` (D5). */
export interface CommissionItemCandidate {
  item_name: string;
  quantity: number;
  net_sales: number;
}

/** The freshness options of every commission read (CLAUDE.md: short staleTime). */
/** The code of the error when the rule history fills every page that fetchAllRows reads. */
const RULES_PAGE_CAP = 'RULES_PAGE_CAP';

/**
 * Errors that a retry cannot change: a bad argument (22023), no capability
 * (42501), a statement timeout (57014), and a full rule history
 * (RULES_PAGE_CAP). A retry of a timeout runs the full calculation again, so
 * the error shows at once.
 */
const NO_RETRY_CODES = new Set(['22023', '42501', '57014', RULES_PAGE_CAP]);

/** The retry rule of the commission reads: the app default, less NO_RETRY_CODES. */
export function retryCommissionQuery(failureCount: number, error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && NO_RETRY_CODES.has(code)) return false;
  return failureCount < 3;
}

const FRESH_QUERY = { staleTime: 30000, refetchOnWindowFocus: true, retry: retryCommissionQuery } as const;

/** All commission query keys sit under `['commissions', restaurantId]` (D9). */
const allKey = (restaurantId: string | undefined) => ['commissions', restaurantId] as const;

export const commissionKeys = {
  all: allKey,
  rules: (restaurantId: string | undefined) => [...allKey(restaurantId), 'rules'] as const,
  logins: (restaurantId: string | undefined, since: string, itemNames?: string[]) =>
    [...allKey(restaurantId), 'logins', since, itemNames ?? null] as const,
  lines: (restaurantId: string | undefined, start: string, end: string) =>
    [...allKey(restaurantId), 'lines', start, end] as const,
  preview: (restaurantId: string | undefined, start: string, end: string, rules: PreviewRule[]) =>
    [...allKey(restaurantId), 'preview', start, end, stableStringify(rules)] as const,
  candidates: (restaurantId: string | undefined, since: string, search: string) =>
    [...allKey(restaurantId), 'candidates', since, search] as const,
  enabled: (restaurantId: string | undefined) => [...allKey(restaurantId), 'enabled'] as const,
};

/** The most rules that one `get_commission_lines` preview call accepts (D3). */
export const PREVIEW_RULES_MAX = 500;

/**
 * The restaurant id of a query. Each query has `enabled: !!restaurantId`, so
 * this throws only when that guard changes.
 */
function requireRestaurantId(restaurantId: string | undefined): string {
  if (!restaurantId) throw new Error('No restaurant selected');
  return restaurantId;
}

/**
 * The `data` of an RPC call, or the error thrown. The generated types return
 * the jsonb result as `Json`, so the caller gives its shape.
 */
function rpcData<T>({ data, error }: { data: unknown; error: unknown }): T {
  if (error) throw error;
  return data as T;
}

type CommissionLinesArgs = Database['public']['Functions']['get_commission_lines']['Args'];

interface CommissionLinesResponse {
  data: CommissionLinesResult | null;
  error: unknown;
}

/**
 * The one typed call of `get_commission_lines` for the hooks. The generated
 * type of its jsonb result is `Json`, so the shape is set here only.
 */
async function callCommissionLines(args: CommissionLinesArgs): Promise<CommissionLinesResponse> {
  const { data, error } = await supabase.rpc('get_commission_lines', args);
  return { data: (data ?? null) as unknown as CommissionLinesResult | null, error };
}

/** The result of one `get_commission_lines` call, or the error thrown. */
function commissionLinesData({ data, error }: CommissionLinesResponse): CommissionLinesResult {
  if (error) throw error;
  if (!data) throw new Error('get_commission_lines returned no result');
  return data;
}

export function useCommissionRules(restaurantId: string | undefined) {
  return useQuery({
    queryKey: commissionKeys.rules(restaurantId),
    queryFn: async (): Promise<CommissionRule[]> => {
      const id = requireRestaurantId(restaurantId);
      // PostgREST returns at most 1,000 rows for one request. Each rate change
      // adds a version, so read all pages. The `id` order makes each page
      // boundary deterministic.
      const { rows, capped } = await fetchAllRows<CommissionRule>((from, to) =>
        asPagedRows<CommissionRule>(
          supabase
            .from('commission_rules')
            .select('id, item_name, item_key, rate_type, rate, effective_from')
            .eq('restaurant_id', id)
            .order('item_name', { ascending: true })
            .order('effective_from', { ascending: false })
            .order('id', { ascending: true })
            .range(from, to),
        ),
      );
      // A capped list drops rules that get_commission_lines still pays.
      if (capped) {
        throw Object.assign(new Error('The commission rule list is incomplete: the query hit the page cap.'), {
          code: RULES_PAGE_CAP,
        });
      }
      return rows;
    },
    enabled: !!restaurantId,
    ...FRESH_QUERY,
  });
}

/**
 * The POS logins (D4). `today` is the restaurant business date that picks the
 * link version in effect. With no `today`, the RPC uses the restaurant time zone.
 */
export function usePosLogins(
  restaurantId: string | undefined,
  since: string,
  itemNames?: string[],
  today?: string,
) {
  return useQuery({
    queryKey: [...commissionKeys.logins(restaurantId, since, itemNames), today ?? null],
    queryFn: async () =>
      rpcData<PosLogin[]>(
        await supabase.rpc('list_pos_logins', {
          p_restaurant_id: requireRestaurantId(restaurantId),
          p_since: since,
          ...(itemNames ? { p_item_names: itemNames } : {}),
          ...(today ? { p_today: today } : {}),
        }),
      ),
    enabled: !!restaurantId && !!since,
    ...FRESH_QUERY,
  });
}

/**
 * The commission lines of `[start, end]`. A range of more than 93 days is
 * split into windows and merged, as the Payroll load does (D7, F28).
 */
export function useCommissionLines(restaurantId: string | undefined, start: string, end: string) {
  return useQuery({
    queryKey: commissionKeys.lines(restaurantId, start, end),
    queryFn: async (): Promise<CommissionLinesResult> => {
      const id = requireRestaurantId(restaurantId);
      const responses = await fetchCommissionWindows(start, end, (windowStart, windowEnd) =>
        callCommissionLines({ p_restaurant_id: id, p_start: windowStart, p_end: windowEnd }),
      );
      return mergeCommissionLinesResults(responses.map(commissionLinesData));
    },
    enabled: !!restaurantId && !!start && !!end,
    ...FRESH_QUERY,
  });
}

/**
 * The lines of `[start, end]` for the given rules, with no rule date limit
 * (D3 preview). Step 3 mounts it only when it is open (D9). The range must be
 * 93 days or less. More than `PREVIEW_RULES_MAX` rules are sent in groups,
 * one call after the other, and the results are merged.
 */
export function useCommissionPreview(
  restaurantId: string | undefined,
  start: string,
  end: string,
  rules: PreviewRule[],
) {
  return useQuery({
    queryKey: commissionKeys.preview(restaurantId, start, end, rules),
    queryFn: async (): Promise<CommissionLinesResult> => {
      const id = requireRestaurantId(restaurantId);
      const results: CommissionLinesResult[] = [];
      for (let index = 0; index < rules.length; index += PREVIEW_RULES_MAX) {
        const group = rules.slice(index, index + PREVIEW_RULES_MAX);
        const response = await callCommissionLines({
          p_restaurant_id: id,
          p_start: start,
          p_end: end,
          p_preview_rules: group as unknown as Json,
        });
        results.push(commissionLinesData(response));
      }
      return mergeCommissionLinesResults(results);
    },
    enabled: !!restaurantId && !!start && !!end && rules.length > 0,
    ...FRESH_QUERY,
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
    queryFn: async () =>
      rpcData<CommissionItemCandidate[]>(
        await supabase.rpc('list_commission_item_candidates', {
          p_restaurant_id: requireRestaurantId(restaurantId),
          p_since: since,
          // An omitted search is NULL in SQL: no filter.
          ...(term === '' ? {} : { p_search: term }),
        }),
      ),
    enabled: canEdit && !!restaurantId && !!since,
    ...FRESH_QUERY,
  });
}

/** The staff check for the "not included" note (D7 staff path). */
export function useRestaurantHasCommissions(restaurantId: string | undefined) {
  return useQuery({
    queryKey: commissionKeys.enabled(restaurantId),
    queryFn: async () =>
      rpcData<boolean>(
        await supabase.rpc('restaurant_has_commissions', { p_restaurant_id: requireRestaurantId(restaurantId) }),
      ),
    enabled: !!restaurantId,
    ...FRESH_QUERY,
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

/** A rule save: the versions to save and the versions that the page showed. */
export interface SaveCommissionRulesInput {
  rules: readonly CommissionRuleInput[];
  known: readonly CommissionRule[];
}

/** A link save: the versions to save and the POS logins that the page showed. */
export interface SavePosLinksInput {
  links: readonly PosLinkInput[];
  known: readonly PosLogin[];
}

const RULE_CONFLICT_TARGET = 'restaurant_id,item_key,effective_from';
const LINK_CONFLICT_TARGET = 'restaurant_id,pos_system,pos_employee_id,effective_from';

/**
 * Invalidates after a save, and after a conflict too: the conflict toast says
 * that the page shows the latest values, so the reads must refresh.
 */
function useSaveCallbacks(restaurantId: string | undefined) {
  const invalidate = useInvalidateCommissionData(restaurantId);
  return {
    onSuccess: invalidate,
    onError: (error: unknown) => (error instanceof CommissionSaveConflictError ? invalidate() : undefined),
  };
}

/**
 * Saves rule versions with the compare-and-swap guard (versionGuard.ts).
 * New versions go in one insert call ("Turn on commissions" sends all of them).
 */
export function useSaveCommissionRules(restaurantId: string | undefined) {
  const callbacks = useSaveCallbacks(restaurantId);
  return useMutation({
    mutationFn: async ({ rules, known }: SaveCommissionRulesInput) => {
      const rid = requireRestaurantId(restaurantId);
      const conflicts: string[] = [];
      const inserts = rules.filter((rule) => !seenRuleVersion(rule, known));
      if (inserts.length > 0) {
        const { data, error } = await supabase
          .from('commission_rules')
          .upsert(
            inserts.map((rule) => ({
              restaurant_id: rid,
              item_name: rule.item_name,
              rate_type: rule.rate_type,
              rate: rule.rate,
              effective_from: rule.effective_from,
            })),
            { onConflict: RULE_CONFLICT_TARGET, ignoreDuplicates: true },
          )
          .select('item_name, effective_from');
        if (error) throw error;
        const saved = new Set((data ?? []).map((row) => `${row.item_name}|${row.effective_from}`));
        for (const rule of inserts) {
          if (!saved.has(`${rule.item_name}|${rule.effective_from}`)) conflicts.push(rule.item_name);
        }
      }
      for (const rule of rules) {
        const seen = seenRuleVersion(rule, known);
        if (!seen) continue;
        const { data, error } = await supabase
          .from('commission_rules')
          .update({ rate_type: rule.rate_type, rate: rule.rate })
          .eq('restaurant_id', rid)
          .eq('id', seen.id)
          .eq('rate_type', seen.rate_type)
          .eq('rate', seen.rate)
          .select('id');
        if (error) throw error;
        if (!data?.length) conflicts.push(rule.item_name);
      }
      if (conflicts.length > 0) throw new CommissionSaveConflictError(conflicts, conflicts);
    },
    ...callbacks,
  });
}

/**
 * Saves link versions of POS logins (D2) with the compare-and-swap guard.
 * New versions go in one insert call. "Confirm all suggestions" sends many,
 * so the reads refresh one time only.
 */
export function useSavePosLink(restaurantId: string | undefined) {
  const callbacks = useSaveCallbacks(restaurantId);
  return useMutation({
    mutationFn: async ({ links, known }: SavePosLinksInput) => {
      const rid = requireRestaurantId(restaurantId);
      const conflicts: PosLinkInput[] = [];
      const inserts = links.filter((link) => !seenLinkVersion(link, known));
      if (inserts.length > 0) {
        const { data, error } = await supabase
          .from('pos_employee_links')
          .upsert(
            inserts.map((link) => ({
              restaurant_id: rid,
              pos_system: link.pos_system,
              pos_employee_id: link.pos_employee_id,
              pos_employee_name: link.pos_employee_name,
              employee_id: link.employee_id,
              earns_commission: link.earns_commission,
              effective_from: link.effective_from,
            })),
            { onConflict: LINK_CONFLICT_TARGET, ignoreDuplicates: true },
          )
          .select('pos_system, pos_employee_id');
        if (error) throw error;
        const saved = new Set((data ?? []).map((row) => loginKey(row as PosLoginIdentity)));
        conflicts.push(...inserts.filter((link) => !saved.has(loginKey(link))));
      }
      for (const link of links) {
        const seen = seenLinkVersion(link, known);
        if (!seen) continue;
        let query = supabase
          .from('pos_employee_links')
          .update({
            pos_employee_name: link.pos_employee_name,
            employee_id: link.employee_id,
            earns_commission: link.earns_commission,
          })
          .eq('restaurant_id', rid)
          .eq('pos_system', link.pos_system)
          .eq('pos_employee_id', link.pos_employee_id)
          .eq('effective_from', link.effective_from)
          .eq('earns_commission', seen.earns_commission);
        query = seen.employee_id === null ? query.is('employee_id', null) : query.eq('employee_id', seen.employee_id);
        const { data, error } = await query.select('pos_employee_id');
        if (error) throw error;
        if (!data?.length) conflicts.push(link);
      }
      if (conflicts.length > 0) {
        throw new CommissionSaveConflictError(
          conflicts.map((link) => loginKey(link)),
          conflicts.map((link) => link.pos_employee_name ?? posLoginTag(link)),
        );
      }
    },
    ...callbacks,
  });
}
