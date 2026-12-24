import { useState } from 'react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ReportState } from '@/components/tax-package/ReportState';
import { inputClass, labelClass } from '@/components/tax-package/shared';
import { ReportTable } from '@/components/tax-package/ReportTable';
import { useTaxReport, type TaxPeriod } from '@/hooks/useTaxPackage';
import { taxSection } from '@/lib/taxPackage/sections';

const REPORTS = ['adjusted_trial_balance', 'trial_balance', 'income_statement', 'balance_sheet', 'cash_flow'] as const;

export function ReportsTab({ restaurantId, period }: { restaurantId: string; period: TaxPeriod }) {
  const [report, setReport] = useState<(typeof REPORTS)[number]>('adjusted_trial_balance');
  const { data, isLoading, error, refetch } = useTaxReport(restaurantId, report, period);
  return (
    <div className="space-y-4">
      <div className="max-w-xs space-y-1.5">
        <Label htmlFor="tax-report" className={labelClass}>Report</Label>
        <Select value={report} onValueChange={(value) => setReport(value as typeof report)}>
          <SelectTrigger id="tax-report" className={inputClass}><SelectValue /></SelectTrigger>
          <SelectContent>
            {REPORTS.map((key) => <SelectItem key={key} value={key}>{taxSection(key).title}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {report === 'adjusted_trial_balance' && (
        <p className="text-[13px] text-muted-foreground">The adjustments are the entries of this year with the label Adjusting.</p>
      )}
      <ReportState isLoading={isLoading} error={error} isEmpty={!data?.length} emptyText="No entries in this period." onRetry={() => refetch()}>
        <ReportTable section={report} rows={data ?? []} />
      </ReportState>
    </div>
  );
}
