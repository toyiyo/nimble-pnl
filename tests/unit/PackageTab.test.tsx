import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PackageTab } from '@/components/tax-package/PackageTab';
import type { StoredTaxPackage } from '@/lib/taxPackage/types';

const lock = vi.fn().mockResolvedValue(undefined);
let packages: StoredTaxPackage[] = [];

vi.mock('@/hooks/useTaxPackage', () => ({
  useTaxPackages: () => ({ data: packages, isLoading: false, error: null, refetch: vi.fn() }),
  useTaxPackageChanges: () => ({ data: 0 }),
  useCreateTaxPackage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useLockTaxPackage: () => ({ mutateAsync: lock, isPending: false }),
}));
vi.mock('@/hooks/useRestaurantClock', () => ({ useRestaurantClock: () => ({ formatInstant: (value: string) => value }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const stored = (id: string, overrides: Partial<StoredTaxPackage> = {}): StoredTaxPackage => ({
  id, restaurant_name: 'Test Grill', period_start: '2025-01-01', period_end: '2025-12-31', created_at: `made-${id}`,
  is_period_over: true, months: [{ month: '2025-01', is_closed: true }, { month: '2025-02', is_closed: false }],
  manifest: [{ section: 'loans', status: 'ready', row_count: 2, page_count: 1 }], locked_at: null, ...overrides,
});
const show = (props: Partial<Parameters<typeof PackageTab>[0]> = {}) => {
  const onDownload = vi.fn().mockResolvedValue(undefined);
  render(<PackageTab restaurantId="r1" period={{ start: '2025-01-01', end: '2025-12-31' }} downloadState={{ step: 'idle' }}
    onDownload={onDownload} hiddenSections={[]} canLock {...props} />);
  return onDownload;
};

describe('PackageTab', () => {
  beforeEach(() => { lock.mockClear(); packages = [stored('new'), stored('old', { locked_at: '2026-01-02' })]; });

  it('shows the open months', () => {
    show();
    expect(screen.getByText('Closed months: 1 of 2. Open: 2025-02')).toBeInTheDocument();
    expect(screen.queryByText(/this period is not over/)).toBeNull();
  });
  it('shows a warning for a period that is not over', () => {
    packages = [stored('new', { is_period_over: false })];
    show();
    expect(screen.getByText(/this period is not over/)).toBeInTheDocument();
  });
  it('lets the user choose an older package and download it', () => {
    const onDownload = show();
    fireEvent.click(screen.getByRole('button', { name: 'Show the package of made-old' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download ZIP' }));
    expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 'old' }), []);
  });
  it('lets the owner lock and unlock a package', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Lock the package' }));
    expect(lock).toHaveBeenCalledWith({ packageId: 'new', locked: true });
    fireEvent.click(screen.getByRole('button', { name: 'Show the package of made-old' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock the package' }));
    expect(lock).toHaveBeenLastCalledWith({ packageId: 'old', locked: false });
  });
  it('shows no lock button to a different role', () => {
    show({ canLock: false });
    expect(screen.queryByRole('button', { name: /ock the package/ })).toBeNull();
  });
  it('shows a section that the user cannot view as not available', () => {
    show({ hiddenSections: ['loans'] });
    expect(screen.getByText('Not available: You cannot view the transactions')).toBeInTheDocument();
  });
});
