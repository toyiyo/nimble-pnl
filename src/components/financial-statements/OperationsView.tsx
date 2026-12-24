import { Skeleton } from '@/components/ui/skeleton';

import { useFoodCosts } from '@/hooks/useFoodCosts';
import { useLaborCostsFromTimeTracking } from '@/hooks/useLaborCostsFromTimeTracking';
import { usePermissions } from '@/hooks/usePermissions';
import { useRevenueBreakdown } from '@/hooks/useRevenueBreakdown';

import { periodLabel } from '@/lib/reportDates';
import { formatCurrency } from '@/utils/pdfExport';
import type { StatementProps } from './shared/StatementView';

/** Register sales, inventory usage and labor. These numbers never go in a statement. */
export function OperationsView({ restaurantId, dateFrom, dateTo }: StatementProps) {
  const { hasCapability, isResolved } = usePermissions();
  const canSeePay = isResolved && hasCapability('view:pay_rates');
  const sales = useRevenueBreakdown(restaurantId, dateFrom, dateTo);
  const usage = useFoodCosts(restaurantId, dateFrom, dateTo);
  const labor = useLaborCostsFromTimeTracking(restaurantId, dateFrom, dateTo);

  const rows = [
    { name: 'Register sales', source: 'Net sales from the point of sale', amount: sales.data?.totals.net_revenue ?? 0, ...sales },
    { name: 'Inventory usage', source: 'The cost of the items that recipes and counts used', amount: usage.totalCost, ...usage },
    {
      name: 'Labor from time punches', source: 'Hours worked and salaries, at the current pay rates', amount: labor.totalCost, ...labor,
      hidden: isResolved && !canSeePay, isLoading: labor.isLoading || !isResolved,
    },
  ];

  return (
    <section className="rounded-xl border border-border/40 bg-background overflow-hidden" aria-label="Operations">
      <header className="px-4 sm:px-6 py-4 border-b border-border/40">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[17px] font-semibold text-foreground">Operations</h2>
          <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">Estimates, not the books</span>
        </div>
        <p className="text-[13px] text-muted-foreground mt-0.5">
          {periodLabel(dateFrom, dateTo)}. Use these numbers to run the day. The other tabs read the ledger.
        </p>
      </header>
      <div className="p-4 sm:p-6 space-y-2">
        {rows.map((row) => (
          <div key={row.name} className="flex items-center justify-between gap-3 px-3 py-2">
            <div>
              <p className="text-[14px] font-medium text-foreground">{row.name}</p>
              <p className="text-[13px] text-muted-foreground">{row.source}</p>
            </div>
            <OperationsAmount {...row} hidden={'hidden' in row && row.hidden === true} />
          </div>
        ))}
      </div>
    </section>
  );
}

function OperationsAmount({ amount, isLoading, error, hidden }: { amount: number; isLoading: boolean; error: Error | null; hidden: boolean }) {
  if (hidden) return <span className="text-[13px] text-muted-foreground">Your role cannot see pay rates</span>;
  if (isLoading) return <span role="status" aria-label="Loads"><Skeleton className="h-5 w-20" /></span>;
  if (error) return <span role="alert" className="text-[13px] text-destructive">Did not load</span>;
  return <span className="text-[14px] font-medium tabular-nums">{formatCurrency(amount)}</span>;
}
