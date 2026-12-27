import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { WAITING_STATUSES, type PosSalesDay, type SalesDayStatus, type TenderKind } from '@/lib/salesPostingUi';

const QUERY_OPTIONS = { staleTime: 30000, refetchOnWindowFocus: true } as const;
/** The newest days, and the oldest days that wait. Together fewer than 100 rows. */
const RECENT_DAYS_LIMIT = 60;
export const WAITING_DAYS_LIMIT = 30;
const IMPORT_CHECK_LIMIT = 45;

const keyOf = (restaurantId: string | null, part: string) => ['sales-posting', restaurantId, part] as const;

export interface SalesPostingSettings {
  start_date: string;
  difference_limit: number;
}

export function useSalesPostingSettings(restaurantId: string | null) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'settings'),
    queryFn: async (): Promise<SalesPostingSettings | null> => {
      const { data, error } = await supabase
        .from('sales_posting_settings')
        .select('start_date, difference_limit')
        .eq('restaurant_id', restaurantId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: Boolean(restaurantId),
    ...QUERY_OPTIONS,
  });
}

const DAY_FIELDS = 'sale_date, pos_source, status, difference, message, journal_entry_id, register_total, our_total';

export function usePosSalesDays(restaurantId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'days'),
    queryFn: async (): Promise<PosSalesDay[]> => {
      // Two reads: an old day that waits must show, also behind the row limit.
      const days = () =>
        supabase.from('pos_sales_days').select(DAY_FIELDS).eq('restaurant_id', restaurantId!).neq('status', 'new');
      const [recent, waiting] = await Promise.all([
        days().order('sale_date', { ascending: false }).order('pos_source').limit(RECENT_DAYS_LIMIT),
        days().in('status', [...WAITING_STATUSES])
          .order('sale_date').order('pos_source').limit(WAITING_DAYS_LIMIT),
      ]);
      if (recent.error) throw recent.error;
      if (waiting.error) throw waiting.error;
      const byKey = new Map(
        [...recent.data, ...waiting.data].map((day) => [`${day.sale_date}:${day.pos_source}`, day]),
      );
      return [...byKey.values()].map((day) => ({ ...day, status: day.status as SalesDayStatus }));
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

export function useSalesPostingAccounts(restaurantId: string | null, enabled = true) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'accounts'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('suggest_sales_posting_accounts', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

export function usePosTenderNames(restaurantId: string | null, enabled = true) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'tenders'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_pos_tender_names', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

export function useDepositsCategorizedAsSales(restaurantId: string | null, enabled = true) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'deposits'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_deposits_categorized_as_sales', {
        p_restaurant_id: restaurantId!,
      });
      if (error) throw error;
      return data;
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

/** Card deposits that did not post, or that no longer agree with the sales. */
export function useCardDepositsToCheck(restaurantId: string | null, enabled = true) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'deposits-to-check'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_card_deposits_to_check', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

/** Each register with sales. is_on is null when the owner did not choose. */
export function useSalesPostingSources(restaurantId: string | null, enabled = true) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'sources'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_sales_posting_sources', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      // The generated type does not know that the column can be null.
      return data as (Omit<(typeof data)[number], 'is_on'> & { is_on: boolean | null })[];
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

/** Read-only: import errors that are still in old rows. The repair has no button. */
export function useImportCheck(restaurantId: string | null, startDate: string, endDate: string, enabled: boolean) {
  return useQuery({
    queryKey: [...keyOf(restaurantId, 'import-check'), startDate, endDate],
    queryFn: async () => {
      const range = { p_restaurant_id: restaurantId!, p_start: startDate, p_end: endDate };
      const [checks, refunds] = await Promise.all([
        supabase.rpc('get_focus_repeated_checks', range).or('extra_total.gt.0,is_lost.is.true').limit(IMPORT_CHECK_LIMIT),
        supabase.rpc('get_toast_refund_differences', range).limit(IMPORT_CHECK_LIMIT),
      ]);
      if (checks.error) throw checks.error;
      if (refunds.error) throw refunds.error;
      return { checks: checks.data, refunds: refunds.data };
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

export interface GiftCardAccountPreview {
  accounts: number;
  ledger_lines: number;
  ledger_balance: number;
  categorized_sales: number;
  sales_total: number;
  categorized_bank_lines: number;
  bank_total: number;
  /** The confirm needs it. It changes when the data changes. */
  preview_token: string;
}

/** The old "Gift Card Redemptions" account. This read is a preview: it changes nothing. */
export function useGiftCardAccountPreview(restaurantId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'gift-card-account'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('retire_gift_card_redemption_account', {
        p_restaurant_id: restaurantId!,
        p_confirm: false,
      });
      if (error) throw error;
      return data as unknown as GiftCardAccountPreview;
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
  });
}

/** Each write of the page. All reads of the page refresh after a write. */
export function useSalesPostingActions(restaurantId: string | null) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const options = {
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['sales-posting', restaurantId] }),
        // A confirmed or posted deposit stops a change from the bank.
        queryClient.invalidateQueries({ queryKey: ['bank-feed-changes'] }),
        // This panel shows the names of the tax and tip accounts.
        queryClient.invalidateQueries({ queryKey: ['revenue-breakdown', restaurantId] }),
      ]);
    },
    onError: (error: Error) =>
      toast({ title: 'The change did not save', description: error.message, variant: 'destructive' }),
  };

  const saveSettings = useMutation({
    mutationFn: async (input: SalesPostingSettings) => {
      const { error } = await supabase.rpc('save_sales_posting_settings', {
        p_restaurant_id: restaurantId!,
        p_start_date: input.start_date,
        p_difference_limit: input.difference_limit,
      });
      if (error) throw error;
    },
    ...options,
  });

  const saveSource = useMutation({
    mutationFn: async (input: { pos_source: string; is_on: boolean }) => {
      const { error } = await supabase.rpc('save_sales_posting_source', {
        p_restaurant_id: restaurantId!,
        p_pos_source: input.pos_source,
        p_is_on: input.is_on,
      });
      if (error) throw error;
    },
    ...options,
  });

  const saveAccounts = useMutation({
    mutationFn: async (inputs: { role: string; qualifier: string; account_id: string }[]) => {
      const results = await Promise.all(
        inputs.map((input) =>
          supabase.rpc('save_sales_posting_account', {
            p_restaurant_id: restaurantId!,
            p_role: input.role,
            p_qualifier: input.qualifier,
            p_account_id: input.account_id,
          }),
        ),
      );
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;
    },
    ...options,
  });

  const addAccount = useMutation({
    mutationFn: async (input: { role: string; qualifier: string }) => {
      const { error } = await supabase.rpc('add_sales_posting_account', {
        p_restaurant_id: restaurantId!,
        p_role: input.role,
        p_qualifier: input.qualifier,
      });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
    },
    ...options,
  });

  const saveTenderKind = useMutation({
    mutationFn: async (input: { pos_source: string; tender_name: string; kind: TenderKind }) => {
      const { error } = await supabase.rpc('save_pos_tender_kind', {
        p_restaurant_id: restaurantId!,
        p_pos_source: input.pos_source,
        p_tender_name: input.tender_name,
        p_kind: input.kind,
      });
      if (error) throw error;
    },
    ...options,
  });

  const postDays = useMutation({
    mutationFn: async (input: { start: string; end: string }) => {
      const { data, error } = await supabase.rpc('post_pos_sales_days', {
        p_restaurant_id: restaurantId!,
        p_start: input.start,
        p_end: input.end,
      });
      if (error) throw error;
      return data;
    },
    ...options,
  });

  const approveDay = useMutation({
    mutationFn: async (day: Pick<PosSalesDay, 'sale_date' | 'pos_source' | 'difference'>) => {
      const { error } = await supabase.rpc('approve_pos_sales_day', {
        p_restaurant_id: restaurantId!,
        p_sale_date: day.sale_date,
        p_pos_source: day.pos_source,
        p_difference: day.difference,
      });
      if (error) throw error;
    },
    ...options,
  });

  const acceptAddedSales = useMutation({
    mutationFn: async (day: Pick<PosSalesDay, 'sale_date' | 'pos_source'>) => {
      const { error } = await supabase.rpc('accept_added_sales', {
        p_restaurant_id: restaurantId!,
        p_sale_date: day.sale_date,
        p_pos_source: day.pos_source,
      });
      if (error) throw error;
    },
    ...options,
  });

  const retireGiftCardAccount = useMutation({
    mutationFn: async (previewToken: string) => {
      const { error } = await supabase.rpc('retire_gift_card_redemption_account', {
        p_restaurant_id: restaurantId!,
        p_confirm: true,
        p_preview_token: previewToken,
      });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
    },
    ...options,
  });

  const confirmDepositMatch = useMutation({
    mutationFn: async (transactionId: string) => {
      const { data, error } = await supabase.rpc('confirm_card_deposit_match', {
        p_restaurant_id: restaurantId!,
        p_transaction_id: transactionId,
      });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ['deposit-match'] });
      return data;
    },
    ...options,
  });

  const postDeposits = useMutation({
    mutationFn: async (transactionIds: string[]) => {
      const { data, error } = await supabase.rpc('post_card_deposits', {
        p_restaurant_id: restaurantId!,
        p_transaction_ids: transactionIds,
      });
      if (error) throw error;
      return data;
    },
    ...options,
  });

  return { saveSettings, saveSource, saveAccounts, addAccount, saveTenderKind, postDays, approveDay, acceptAddedSales, retireGiftCardAccount, confirmDepositMatch, postDeposits };
}
