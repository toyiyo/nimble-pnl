import { useCallback, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { buildArchiveInWorker, loadTaxPackage, saveFile } from '@/lib/taxPackage/download';
import type { Capability } from '@/lib/permissions/types';
import type { ReportRow, StoredTaxPackage, TaxPackageHeader, TaxPackagePage, TaxSectionKey } from '@/lib/taxPackage/types';

const STALE_TIME = 30_000;
export const LEDGER_PAGE_SIZE = 50;
export const HISTORY_PAGE_SIZE = 50;

export interface TaxPeriod {
  start: string;
  end: string;
}

/** The functions of the page that return report rows. */
async function callReport(name: string, args: Record<string, unknown>): Promise<ReportRow[]> {
  const { data, error } = await supabase.rpc(name as never, args as never);
  if (error) throw error;
  return (data ?? []) as ReportRow[];
}

type LiveSection = Exclude<TaxSectionKey, 'general_ledger' | 'equipment' | 'loans' | 'bank_reconciliations'>;

/** The same functions as tax_package_build in 20261226110400_tax_package.sql. */
const REPORT_FUNCTIONS: Record<LiveSection, { name: string; asOf?: boolean }> = {
  adjusted_trial_balance: { name: 'get_adjusted_trial_balance' },
  trial_balance: { name: 'get_trial_balance', asOf: true },
  income_statement: { name: 'get_income_statement' },
  balance_sheet: { name: 'get_balance_sheet', asOf: true },
  cash_flow: { name: 'get_cash_flow_statement' },
  sales_tax: { name: 'get_sales_tax_report' },
  tax_lines: { name: 'get_tax_line_report' },
};

export function useTaxReport(restaurantId: string, section: LiveSection, period: TaxPeriod) {
  const { name, asOf } = REPORT_FUNCTIONS[section];
  return useQuery({
    queryKey: ['tax-report', restaurantId, section, period.start, period.end],
    queryFn: () => callReport(name, asOf
      ? { p_restaurant_id: restaurantId, p_as_of: period.end }
      : { p_restaurant_id: restaurantId, p_start: period.start, p_end: period.end }),
    enabled: !!restaurantId && !!period.start && !!period.end && period.start <= period.end,
    staleTime: STALE_TIME,
  });
}

export function useSalesTaxDifferences(restaurantId: string, period: TaxPeriod) {
  return useQuery({
    queryKey: ['tax-report', restaurantId, 'sales_tax_differences', period.start, period.end],
    queryFn: () => callReport('get_sales_tax_differences', { p_restaurant_id: restaurantId, p_start: period.start, p_end: period.end }),
    enabled: !!restaurantId && !!period.start && !!period.end && period.start <= period.end,
    staleTime: STALE_TIME,
  });
}

export function useGeneralLedger(restaurantId: string, period: TaxPeriod, accountId: string | null, page: number) {
  return useQuery({
    queryKey: ['tax-report', restaurantId, 'general_ledger', period.start, period.end, accountId, page],
    queryFn: () => callReport('get_general_ledger', {
      p_restaurant_id: restaurantId, p_start: period.start, p_end: period.end,
      p_account_id: accountId, p_limit: LEDGER_PAGE_SIZE, p_offset: page * LEDGER_PAGE_SIZE,
    }),
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
    placeholderData: keepPreviousData,
  });
}

export interface HistoryEvent {
  id: number;
  event_type: string;
  entity_type: string;
  reason: string | null;
  source: string;
  created_at: string;
  old_values: ReportRow | null;
  new_values: ReportRow | null;
}

/** The newest events first. The last id is the cursor, so a new event moves no page. */
export function useLedgerHistory(restaurantId: string) {
  return useInfiniteQuery({
    queryKey: ['ledger-history', restaurantId],
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }): Promise<HistoryEvent[]> => {
      let query = supabase
        .from('ledger_history' as never)
        .select('id, event_type, entity_type, reason, source, created_at, old_values, new_values')
        .eq('restaurant_id', restaurantId)
        .order('id', { ascending: false })
        .limit(HISTORY_PAGE_SIZE);
      if (pageParam !== null) query = query.lt('id', pageParam);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as unknown as HistoryEvent[];
    },
    getNextPageParam: (last) => (last.length === HISTORY_PAGE_SIZE ? last[last.length - 1].id : undefined),
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
  });
}

/** The stored packages of the period, the newest first. */
export function useTaxPackages(restaurantId: string, period: TaxPeriod) {
  return useQuery({
    queryKey: ['tax-package', restaurantId, period.start, period.end],
    queryFn: async (): Promise<StoredTaxPackage[]> => {
      const { data, error } = await supabase
        .from('tax_packages' as never)
        .select('id, restaurant_name, period_start, period_end, created_at, manifest, months, is_period_over, locked_at')
        .eq('restaurant_id', restaurantId)
        .eq('period_start', period.start)
        .eq('period_end', period.end)
        .order('package_number', { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as StoredTaxPackage[];
    },
    enabled: !!restaurantId,
    staleTime: STALE_TIME,
  });
}

/** The number of changes to the books after the build of the package. */
export function useTaxPackageChanges(restaurantId: string, packageId: string | undefined) {
  return useQuery({
    queryKey: ['tax-package', restaurantId, 'changes', packageId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_tax_package_changes' as never, { p_package_id: packageId } as never);
      if (error) throw error;
      return Number(data);
    },
    enabled: !!packageId,
    staleTime: STALE_TIME,
  });
}

export function useLockTaxPackage(restaurantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ packageId, locked }: { packageId: string; locked: boolean }) => {
      const { error } = await supabase.rpc('set_tax_package_lock' as never, { p_package_id: packageId, p_locked: locked } as never);
      if (error) throw error;
    },
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tax-package', restaurantId] }),
      queryClient.invalidateQueries({ queryKey: ['ledger-history', restaurantId] }),
    ]),
  });
}

export function useCreateTaxPackage(restaurantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (period: TaxPeriod) => {
      const { error } = await supabase.rpc('create_tax_package' as never, {
        p_restaurant_id: restaurantId, p_start: period.start, p_end: period.end,
      } as never);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tax-package', restaurantId] }),
  });
}

export async function fetchTaxPage(packageId: string, section: TaxSectionKey, page: number): Promise<TaxPackagePage | null> {
  const { data, error } = await supabase
    .from('tax_package_pages' as never)
    .select('rows')
    .eq('package_id', packageId)
    .eq('section', section)
    .eq('page', page)
    .maybeSingle();
  if (error) throw error;
  return data as unknown as TaxPackagePage | null;
}

export type DownloadState = { step: 'idle' } | { step: 'read'; done: number; total: number } | { step: 'files' };

/** The sections that need one more right, as in the policy of tax_package_pages. */
export function hiddenTaxSections(hasCapability: (capability: Capability) => boolean): TaxSectionKey[] {
  return [
    ...(hasCapability('view:assets') ? [] : ['equipment' as const]),
    ...(hasCapability('view:transactions') ? [] : ['loans' as const, 'bank_reconciliations' as const]),
  ];
}

/** Get the pages, make the files in the worker and save the ZIP file. */
export function useTaxPackageDownload() {
  const [state, setState] = useState<DownloadState>({ step: 'idle' });
  const download = useCallback(async (header: TaxPackageHeader, hidden: readonly TaxSectionKey[]) => {
    setState({ step: 'read', done: 0, total: 0 });
    try {
      const loaded = await loadTaxPackage(header, fetchTaxPage, (done, total) => setState({ step: 'read', done, total }), hidden);
      setState({ step: 'files' });
      saveFile(await buildArchiveInWorker(loaded));
    } finally {
      setState({ step: 'idle' });
    }
  }, []);
  return { state, download };
}

export interface TaxLineValues {
  tax_line: string;
  tax_form: string;
  note: string;
}

export function useSaveTaxLine(restaurantId: string) {
  const queryClient = useQueryClient();
  return useCallback(async (accountId: string, values: TaxLineValues, old: TaxLineValues) => {
    // Send only the changed fields. NULL keeps the value of a different user.
    const changed = (key: keyof TaxLineValues) => (values[key].trim() === old[key].trim() ? null : values[key]);
    const { error } = await supabase.rpc('set_tax_line' as never, {
      p_restaurant_id: restaurantId, p_account_id: accountId,
      p_tax_line: changed('tax_line'), p_tax_form: changed('tax_form'), p_note: changed('note'),
    } as never);
    if (error) throw error;
    // Put the new value in the cache, so the input does not show the old one
    // before the next read.
    queryClient.setQueriesData<ReportRow[]>({ queryKey: ['tax-report', restaurantId, 'tax_lines'] }, (rows) =>
      rows?.map((row) => (row.account_id === accountId
        ? { ...row, tax_line: values.tax_line.trim() || null, tax_form: values.tax_form.trim() || null, note: values.note.trim() || null }
        : row)));
    // An invalidate does not start a new read while the first read of a query
    // runs. That read can be older than this save, so cancel it first.
    const keys = [['tax-report', restaurantId, 'tax_lines'], ['tax-package', restaurantId], ['ledger-history', restaurantId]];
    await Promise.all(keys.map(async (queryKey) => {
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    }));
  }, [queryClient, restaurantId]);
}
