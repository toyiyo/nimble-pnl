import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ReportState } from '@/components/tax-package/ReportState';
import { inputClass, labelClass } from '@/components/tax-package/shared';
import { ReportTable } from '@/components/tax-package/ReportTable';
import { LEDGER_PAGE_SIZE, useGeneralLedger, useTaxReport, type TaxPeriod } from '@/hooks/useTaxPackage';
import { formatCount } from '@/lib/taxPackage/sections';

const ALL = 'all';

export function LedgerTab({ restaurantId, period }: { restaurantId: string; period: TaxPeriod }) {
  const [account, setAccount] = useState(ALL);
  const [page, setPage] = useState(0);
  const accounts = useTaxReport(restaurantId, 'trial_balance', period);
  const { data, isLoading, isFetching, error, refetch } = useGeneralLedger(restaurantId, period, account === ALL ? null : account, page);
  const total = Number(data?.[0]?.total_count ?? 0);
  const first = page * LEDGER_PAGE_SIZE + 1;

  return (
    <div className="space-y-4">
      <div className="max-w-xs space-y-1.5">
        <Label htmlFor="ledger-account" className={labelClass}>Account</Label>
        <Select value={account} onValueChange={(value) => { setAccount(value); setPage(0); }}>
          <SelectTrigger id="ledger-account" className={inputClass}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All accounts</SelectItem>
            {accounts.data?.map((row) => (
              <SelectItem key={String(row.account_id)} value={String(row.account_id)}>{`${row.account_code} ${row.account_name}`}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <ReportState isLoading={isLoading} error={error} isEmpty={!data?.length} emptyText="No ledger lines in this period." onRetry={() => refetch()}>
        <ReportTable section="general_ledger" rows={data ?? []} />
        <div className="mt-3 flex items-center justify-between gap-3">
          <p role="status" className="text-[13px] text-muted-foreground">
            Lines {formatCount(first)} to {formatCount(Math.min(first + LEDGER_PAGE_SIZE - 1, total))} of {formatCount(total)}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" className="h-9 rounded-lg text-[13px]" disabled={page === 0 || isFetching} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button variant="outline" className="h-9 rounded-lg text-[13px]" disabled={(page + 1) * LEDGER_PAGE_SIZE >= total || isFetching} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        </div>
      </ReportState>
    </div>
  );
}
