import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ReportState } from '@/components/tax-package/ReportState';
import { inputClass, labelClass } from '@/components/tax-package/shared';
import { ReportTable } from '@/components/tax-package/ReportTable';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useSalesTaxDifferences, useTaxReport, type TaxPeriod } from '@/hooks/useTaxPackage';
import { formatCurrency } from '@/lib/utils';

/** Sales tax returns are monthly or quarterly, so this tab has its own dates. */
function lastMonth(today: string): TaxPeriod {
  const [year, month] = today.split('-').map(Number);
  const end = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
  return { start: `${end.slice(0, 8)}01`, end };
}

export function SalesTaxTab({ restaurantId }: { restaurantId: string }) {
  const { today } = useRestaurantClock();
  const [period, setPeriod] = useState(() => lastMonth(today));
  const isValid = !!period.start && !!period.end && period.start <= period.end;
  const { data, isLoading, error, refetch } = useTaxReport(restaurantId, 'sales_tax', period);
  const days = useSalesTaxDifferences(restaurantId, period);

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        This is a worksheet. EasyShiftHQ does not file a sales tax return.
      </p>
      <div className="grid max-w-md grid-cols-2 gap-3">
        {(['start', 'end'] as const).map((key) => (
          <div key={key} className="space-y-1.5">
            <Label htmlFor={`sales-tax-${key}`} className={labelClass}>{key === 'start' ? 'From' : 'To'}</Label>
            <Input id={`sales-tax-${key}`} type="date" value={period[key]} onChange={(event) => setPeriod({ ...period, [key]: event.target.value })} className={inputClass} />
          </div>
        ))}
      </div>
      {!isValid ? (
        <p role="alert" className="text-[13px] text-destructive">The end date must be on or after the start date.</p>
      ) : (
        <ReportState isLoading={isLoading} error={error} isEmpty={!data?.length} emptyText="No data in this period." onRetry={() => refetch()}>
          <ReportTable section="sales_tax" rows={data ?? []} />
          <div className="space-y-2">
            <h2 className="text-[14px] font-medium text-foreground">Days with a tax difference</h2>
            <ReportState isLoading={days.isLoading} error={days.error} isEmpty={!days.data?.length} emptyText="The register tax equals the ledger tax on each day." onRetry={() => days.refetch()}>
              <div className="overflow-x-auto rounded-xl border border-border/40">
                <table className="w-full text-[13px]">
                  <thead className="bg-muted/50">
                    <tr>
                      {['Day', 'Register tax', 'Ledger tax', 'Difference'].map((header, index) => (
                        <th key={header} scope="col" className={`px-3 py-2.5 text-[12px] font-medium text-muted-foreground ${index ? 'text-right' : 'text-left'}`}>{header}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {days.data?.map((row) => (
                      <tr key={String(row.day)} className="border-t border-border/40 text-foreground">
                        <td className="px-3 py-2">{String(row.day)}</td>
                        {['register_tax', 'ledger_tax', 'difference'].map((key) => (
                          <td key={key} className="px-3 py-2 text-right tabular-nums">{formatCurrency(Number(row[key]))}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ReportState>
          </div>
        </ReportState>
      )}
    </div>
  );
}
