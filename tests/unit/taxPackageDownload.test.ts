import { describe, expect, it, vi } from 'vitest';
import { loadTaxPackage } from '@/lib/taxPackage/download';
import type { TaxPackageHeader, TaxPackagePage } from '@/lib/taxPackage/types';

const header: TaxPackageHeader = {
  id: 'p1', restaurant_name: 'Test Taqueria', period_start: '2025-01-01', period_end: '2025-12-31', created_at: '2026-01-15T10:00:00Z', is_period_over: true, months: [],
  manifest: [
    { section: 'trial_balance', status: 'ready', reason: '', page_count: 1, row_count: 1 },
    { section: 'general_ledger', status: 'ready', reason: '', page_count: 2, row_count: 3 },
    { section: 'loans', status: 'not_available', reason: 'No loan register exists', page_count: 1, row_count: 0 },
  ],
};
const pages: Record<string, TaxPackagePage> = {
  'trial_balance/0': { rows: [{ n: 1 }] },
  'general_ledger/0': { rows: [{ n: 1 }, { n: 2 }] },
  'general_ledger/1': { rows: [{ n: 3 }] },
  'loans/0': { rows: [] },
};

describe('loadTaxPackage', () => {
  it('reads one page for each request and keeps the order', async () => {
    const fetchPage = vi.fn(async (_id: string, section: string, page: number) => pages[`${section}/${page}`] ?? null);
    const progress = vi.fn();
    const pkg = await loadTaxPackage(header, fetchPage, progress);
    expect(pkg.rows.general_ledger).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(fetchPage).toHaveBeenCalledTimes(4);
    expect(progress).toHaveBeenLastCalledWith(4, 4);
  });

  it('refuses a package that lost a page', async () => {
    const fetchPage = async (_id: string, section: string, page: number) => (section === 'general_ledger' && page === 1 ? null : pages[`${section}/${page}`]);
    await expect(loadTaxPackage(header, fetchPage)).rejects.toThrow('This package is not complete. Make a new package.');
  });

  it('names a section that the user cannot view, and does not ask for its pages', async () => {
    const fetchPage = vi.fn(async (_id: string, section: string, page: number) => pages[`${section}/${page}`] ?? null);
    const full = { ...header, manifest: header.manifest.map((entry) => ({ ...entry, status: 'ready' as const, reason: '' })) };
    const pkg = await loadTaxPackage(full, fetchPage, undefined, ['loans']);
    expect(fetchPage.mock.calls.map(([, section]) => section)).not.toContain('loans');
    expect(pkg.header.manifest.find((entry) => entry.section === 'loans')).toMatchObject({ status: 'not_available', reason: 'You cannot view the transactions' });
  });

  it('refuses a page that has too few rows', async () => {
    const fetchPage = async (_id: string, section: string, page: number) => (section === 'general_ledger' && page === 1 ? { rows: [] } : pages[`${section}/${page}`]);
    await expect(loadTaxPackage(header, fetchPage)).rejects.toThrow('This package is not complete. Make a new package.');
  });
});
