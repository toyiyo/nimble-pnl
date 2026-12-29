import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { usePermissions } from '@/hooks/usePermissions';
import type { LedgerSegment } from '@/hooks/useLedgerSegments';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useSalesPostingSettings } from '@/hooks/useSalesPosting';
import { countChanges, useApplyToPastEntries, useSegmentPreview, type MonthPreview } from '@/hooks/useSegmentSetup';

import { firstNameDay, kindWords, pastPeriods, sharedHelp, type PastPeriodId } from '@/lib/accounting/segmentSetup';
import { formatDateOnly } from '@/lib/dateOnly';
import { countOf } from '@/lib/salesPostingSetup';
import { formatCurrency } from '@/lib/utils';

import { PanelState } from './PanelState';

const HELP = 'text-[13px] text-muted-foreground';
const FIELD_LABEL = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const FIELD = 'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg';
const monthName = (start: string) => formatDateOnly(start, 'MMMM yyyy');
const entries = (count: number, word = '') => `${count} ${word}${count === 1 ? 'entry' : 'entries'}`;

/** The result of one month: the amount after the change, and the amount of today below it. */
function PreviewTable({ month }: { month: MonthPreview }) {
  const rows = [
    { label: 'Sales', now: 'sales_now', after: 'sales_after' },
    { label: 'Costs', now: 'costs_now', after: 'costs_after' },
  ] as const;
  return (
    <div className="relative overflow-x-auto rounded-xl border border-border/40" role="region" aria-label={`Result for ${monthName(month.start)}`} tabIndex={0}>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-border/40 bg-muted/30">
            <th scope="col" className="px-3 py-2 text-left text-[13px] font-medium text-muted-foreground">After the change</th>
            {month.columns.map((column) => (
              <th key={column.segment_id ?? column.type} scope="col" className="px-3 py-2 text-right text-[13px] font-semibold text-foreground">{column.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, now, after }) => (
            <tr key={label} className="border-b border-border/40 last:border-0">
              <th scope="row" className="px-3 py-2 text-left text-[14px] font-normal text-foreground">{label}</th>
              {month.columns.map((column) => (
                <td key={column.segment_id ?? column.type} className="whitespace-nowrap px-3 py-2 text-right text-[14px] tabular-nums text-foreground">
                  {formatCurrency(column[after])}
                  {column[after] !== column[now] && <span className="block text-[12px] text-muted-foreground">now {formatCurrency(column[now])}</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The preview and the change of past entries. Nothing changes before the click on the button. */
export function PastEntriesPanel({ restaurantId, segments }: { restaurantId: string; segments: readonly LedgerSegment[] }) {
  const { today, toBusinessDay } = useRestaurantClock();
  const { hasCapability } = usePermissions();
  const { data: posting } = useSalesPostingSettings(restaurantId);
  const [periodId, setPeriodId] = useState<PastPeriodId>('quarter');
  const [monthStart, setMonthStart] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const periods = pastPeriods(today);
  const period = periods.find(({ id }) => id === periodId)!;
  const { data = [], isLoading, isFetching, error, refetch } = useSegmentPreview(restaurantId, period.start, period.end);
  const apply = useApplyToPastEntries(restaurantId);

  const { bank, sales } = countChanges(data);
  const total = bank.to_change + sales.to_change;
  const withChanges = data.find((month) => month.bank.to_change + month.sales.to_change > 0);
  const month = data.find(({ start }) => start === monthStart) ?? withChanges ?? data[0];
  const words = kindWords(segments);
  const canApply = hasCapability('edit:transactions');
  const dates = `${formatDateOnly(period.start, 'MMM d, yyyy')} to ${formatDateOnly(period.end, 'MMM d, yyyy')}`;
  const hasSharedCosts = month?.columns.some((column) => column.type === 'shared' && column.costs_after !== 0);
  const soldNothing = hasSharedCosts && month?.columns.every((column) => column.type !== 'segment' || column.sales_after <= 0);

  const nameDay = firstNameDay(segments, toBusinessDay);
  const longDate = (date: string) => formatDateOnly(date, 'MMMM d, yyyy');
  // Before this day the books have no register sales. Bank deposits can stand for them. undefined: not read yet.
  const hasDepositSales = posting !== undefined
    && data.some(({ start, bank: { to_change } }) => to_change > 0 && (posting === null || start < posting.start_date));

  const run = () => {
    if (apply.isPending) return;
    setProgress(null);
    // Keep the same month in view after the change.
    if (month) setMonthStart(month.start);
    apply.mutate({ start: period.start, end: period.end, onMonth: (done, count) => setProgress({ done, total: count }) });
  };

  return (
    <div className="space-y-4">
      <p className={HELP}>
        Your answers already apply to new entries.{' '}
        {nameDay && `You added the ${words.many} on ${longDate(nameDay)}. An entry that posted before that day has no ${words.one}, until you change it here. `}
        Look at the result first.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="past-period" className={FIELD_LABEL}>Past entries of</Label>
          <Select value={periodId} onValueChange={(value) => setPeriodId(value as PastPeriodId)} disabled={apply.isPending}>
            <SelectTrigger id="past-period" className={FIELD}><SelectValue /></SelectTrigger>
            <SelectContent>{periods.map(({ id, label }) => <SelectItem key={id} value={id}>{label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {month && data.length > 1 && (
          <div className="space-y-2">
            <Label htmlFor="past-month" className={FIELD_LABEL}>Show the result for</Label>
            <Select value={month.start} onValueChange={setMonthStart}>
              <SelectTrigger id="past-month" className={FIELD}><SelectValue /></SelectTrigger>
              <SelectContent>{data.map(({ start }) => <SelectItem key={start} value={start}>{monthName(start)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
      </div>
      {isLoading && <p role="status" className={HELP}>The app reads each month. A long period can take a minute.</p>}
      <PanelState isLoading={isLoading} error={error} isEmpty={!month} emptyText="No month to show." onRetry={() => refetch()}>
        {month && (
          <>
            <PreviewTable month={month} />
            <p className={HELP}>{sharedHelp(segments)} The report divides them between the {words.many} by the sales of each month.</p>
            {soldNothing && (
              <p role="status" className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5 text-[13px] text-foreground">
                No {words.one} has sales in {monthName(month.start)}. So the report cannot divide the costs of that month. Check that your register sales are in the books.
              </p>
            )}
          </>
        )}
        {hasDepositSales && (
          <p className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5 text-[13px] text-foreground">
            {posting ? `Before ${longDate(posting.start_date)}, your register sales are not in the books.` : 'Your register sales are not in the books.'}{' '}
            If you used bank deposits as sales, the split follows the bank account. If one register sells items of more than one {words.one}, that split can be wrong.
          </p>
        )}
        <div className="space-y-2 rounded-xl border border-border/40 bg-muted/30 p-4" aria-live="polite">
          <p className="text-[14px] font-medium text-foreground">
            {total === 0
              ? `No past entry needs a change (${dates}).`
              : `${countOf(sales.to_change, 'register day')} and ${countOf(bank.to_change, 'bank transaction')} get a new ${words.one} (${dates}).`}
          </p>
          <p className={HELP}>
            The app replaces each entry with the same amounts and the new {words.one}. The totals of your books stay the same, and so do the choices that you made on a transaction.
          </p>
          {bank.closed + sales.closed > 0 && <p className={HELP}>{entries(bank.closed + sales.closed)} in a closed month will not change.</p>}
          {sales.blocked > 0 && (
            <p className={HELP}>{countOf(sales.blocked, 'register day')} will not change now, because something else about the day also changed or waits for you. Look at Sales Posting.</p>
          )}
          {bank.blocked > 0 && (
            <p className={HELP}>{countOf(bank.blocked, 'bank transaction')} will not change. Open each one and save its category again.</p>
          )}
          {apply.isSuccess && !apply.isPending && (
            <p className="text-[13px] font-medium text-foreground">
              Done. {countOf(apply.data.sales, 'register day')} and {countOf(apply.data.bank, 'bank transaction')} changed.
            </p>
          )}
          {apply.error && (
            <p role="alert" className="text-[13px] text-destructive">
              The change stopped: {apply.error.message}. The entries that changed before keep their new {words.one}. Click the button again to do the others.
            </p>
          )}
        </div>
        {!canApply && total > 0 && <p className={HELP}>A person who can edit transactions must do this change.</p>}
        {canApply && total > 0 && (
          <Button
            type="button" onClick={run} disabled={apply.isPending || isFetching} aria-busy={apply.isPending}
            className="h-auto min-h-9 whitespace-normal px-4 py-2 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
          >
            {apply.isPending
              ? `The change runs${progress ? `: month ${progress.done + 1} of ${progress.total}` : ''}…`
              : `Change ${entries(total, 'past ')}`}
          </Button>
        )}
      </PanelState>
    </div>
  );
}
