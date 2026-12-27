import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useToast } from '@/hooks/use-toast';
import { isUsableStartDate, showDate } from '@/lib/salesPostingSetup';
import { WAITING_DAYS_LIMIT, WAITING_STATUSES, type PosSalesDay, type SalesDayStatus, type TenderKind } from '@/lib/salesPostingUi';

const QUERY_OPTIONS = { staleTime: 30000, refetchOnWindowFocus: true } as const;
/**
 * The two deposit reads can take 2 seconds for many open deposits. So a window focus reads
 * them less often, and a new visit always reads them: the Banks page can change a deposit.
 */
const SLOW_QUERY_OPTIONS = { staleTime: 60000, refetchOnWindowFocus: true, refetchOnMount: 'always' } as const;
const SLOW_PARTS: ReadonlySet<unknown> = new Set(['deposits', 'deposits-to-check']);
/** The newest days. With the oldest days that wait, fewer than 100 rows. */
const RECENT_DAYS_LIMIT = 60;
const IMPORT_CHECK_LIMIT = 45;
const FIRST_DAY_INTERVAL_MS = 60000;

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

/** `waitsForFirstDay`: the server posts the first days some minutes after the start, so the page reads again. */
export function usePosSalesDays(restaurantId: string | null, enabled: boolean, waitsForFirstDay = false) {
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
    refetchInterval: ({ state }) =>
      waitsForFirstDay && !state.data?.some((day) => day.status === 'posted') ? FIRST_DAY_INTERVAL_MS : false,
  });
}

export function useSalesPostingAccounts(restaurantId: string | null, enabled = true) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'accounts'),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('suggest_sales_posting_accounts', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      // The generated type does not know that these columns can be null.
      return data as (Omit<(typeof data)[number], 'account_id' | 'suggested_account_id' | 'example_items'> & {
        account_id: string | null;
        suggested_account_id: string | null;
        example_items: string[] | null;
      })[];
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
    ...SLOW_QUERY_OPTIONS,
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
    ...SLOW_QUERY_OPTIONS,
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

/** True when a Deposit Match rule is active. Without one, no deposit pays the card sales. */
export function useHasDepositMatchRule(restaurantId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: keyOf(restaurantId, 'has-deposit-match-rule'),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('deposit_match_rules').select('id').eq('restaurant_id', restaurantId!).eq('active', true).limit(1);
      if (error) throw error;
      return data.length > 0;
    },
    enabled: Boolean(restaurantId) && enabled,
    ...QUERY_OPTIONS,
    refetchOnMount: 'always',
  });
}

/** The deposits from this date that are in a sales account. They can count two times after the start. */
export function useSalesDepositCount(restaurantId: string | null, startDate: string, enabled = true) {
  return useQuery({
    queryKey: [...keyOf(restaurantId, 'deposit-count'), startDate],
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc('count_deposits_in_sales_accounts', { p_restaurant_id: restaurantId!, p_start_date: startDate })
        .single();
      if (error) throw error;
      return { count: data.deposit_count, total: data.deposit_total };
    },
    enabled: Boolean(restaurantId) && enabled && isUsableStartDate(startDate),
    // The owner changes a category on the Banks page, and then returns to this page.
    // A return always reads again. The short time stops a second read of the same date at the first render.
    staleTime: 5000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
}

const TYPING_DELAY_MS = 400;

export interface StartDateCheck {
  isLoading: boolean;
  /** The page reads the count again. The old count still shows. */
  isRefreshing: boolean;
  hasError: boolean;
  /** null: the count of this date is not known. */
  deposits: { count: number; total: number } | null;
  retry: () => void;
}

/** Counts the deposits of the date in the form. It waits until the person stops typing. */
export function useStartDateCheck(restaurantId: string | null, startDate: string, enabled = true): StartDateCheck {
  const settledDate = useDebouncedValue(startDate, TYPING_DELAY_MS);
  const count = useSalesDepositCount(restaurantId, settledDate, enabled);
  const isCurrent = enabled && settledDate === startDate;
  return {
    isLoading: enabled && isUsableStartDate(startDate) && (!isCurrent || count.isLoading),
    isRefreshing: isCurrent && count.isFetching && !count.isLoading,
    hasError: isCurrent && count.isError,
    deposits: isCurrent && !count.isError ? count.data ?? null : null,
    retry: () => void count.refetch(),
  };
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

export interface AccountChoice {
  role: string;
  qualifier: string;
  /** null deletes the choice. */
  account_id: string | null;
}

/** Each write of the page. All reads of the page refresh after a write. */
export function useSalesPostingActions(restaurantId: string | null) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const refresh = (areSlow: boolean) =>
    queryClient.invalidateQueries({
      queryKey: ['sales-posting', restaurantId],
      predicate: ({ queryKey }) => SLOW_PARTS.has(queryKey[2]) === areSlow,
    });
  const options = {
    // With a new key, React Query lets go of the writes of the last restaurant. Without it, a write
    // that waits in a `scope` gets the new restaurantId.
    mutationKey: ['sales-posting', restaurantId],
    onSettled: async () => {
      // The controls come back before the slow reads end.
      void refresh(true);
      // This panel shows the names of the tax and tip accounts.
      void queryClient.invalidateQueries({ queryKey: ['revenue-breakdown', restaurantId] });
      await refresh(false);
    },
    onError: (error: Error) =>
      toast({ title: 'The change did not save', description: error.message, variant: 'destructive' }),
  };

  /** A write on a deposit waits for the deposit lists, so nobody can post the same row again. */
  const depositOptions = {
    ...options,
    onSettled: async () => {
      // A confirmed or posted deposit stops a change from the bank.
      void queryClient.invalidateQueries({ queryKey: ['bank-feed-changes'] });
      await Promise.all([refresh(true), refresh(false)]);
    },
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

  /** The first start. The confirm dialog shows an error, so no toast shows. */
  const startPosting = useMutation({
    mutationKey: options.mutationKey,
    mutationFn: async (input: SalesPostingSettings & { sources: Record<string, boolean> }) => {
      const { error } = await supabase.rpc('start_sales_posting', {
        p_restaurant_id: restaurantId!,
        p_start_date: input.start_date,
        p_difference_limit: input.difference_limit,
        p_sources: input.sources,
      });
      if (error) throw error;
    },
    // Not in the component: the setup guide goes away before a callback there can run.
    onSuccess: (_data, input) => toast({ title: `Sales posting starts on ${showDate(input.start_date)}` }),
    onSettled: options.onSettled,
  });

  const saveSource = useMutation({
    // The controls stay on during a save, so the focus stays. The writes run one after the other.
    scope: { id: 'sales-posting-source' },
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
    scope: { id: 'sales-posting-accounts' },
    mutationFn: async (inputs: AccountChoice[]) => {
      const results = await Promise.all(
        inputs.map((input) =>
          supabase.rpc('save_sales_posting_account', {
            p_restaurant_id: restaurantId!,
            p_role: input.role,
            p_qualifier: input.qualifier,
            // The function accepts null. The generated type does not know this.
            p_account_id: input.account_id as string,
          }),
        ),
      );
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;
    },
    ...options,
  });

  /** Deletes the choice of each register category. The server refuses a list that is not current. */
  const resetCategories = useMutation({
    scope: { id: 'sales-posting-accounts' },
    mutationFn: async (choices: Record<string, string>) => {
      const { error } = await supabase.rpc('reset_sales_category_accounts', {
        p_restaurant_id: restaurantId!,
        p_choices: choices,
      });
      if (error) throw error;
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
    scope: { id: 'sales-posting-tender-kind' },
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
    ...depositOptions,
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
    ...depositOptions,
  });

  const isSavingAccounts = saveAccounts.isPending || resetCategories.isPending || addAccount.isPending;

  return {
    saveSettings, startPosting, saveSource, saveAccounts, resetCategories, addAccount, isSavingAccounts, saveTenderKind,
    postDays, approveDay, acceptAddedSales, retireGiftCardAccount, confirmDepositMatch, postDeposits,
  };
}
