import type { useImportCheck } from '@/hooks/useSalesPosting';
import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/lib/utils';

type ImportCheck = NonNullable<ReturnType<typeof useImportCheck>['data']>;

const REFUND_PROBLEMS: Record<string, string> = {
  booked_amount: 'The refund in your sales has a different amount',
  full_refund_is_not_the_payment: 'A full refund does not equal its payment',
};
const ROW_CLASS =
  'flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-4 rounded-xl border border-border/40 bg-background';
const showDate = (date: string) => formatDateOnly(date, 'MMM d, yyyy');

export function ImportCheckTab({ checks, refunds }: Readonly<ImportCheck>) {
  if (checks.length === 0 && refunds.length === 0) {
    return (
      <div className="rounded-xl border border-border/40 bg-muted/30 p-8 text-center">
        <p className="text-[14px] font-medium text-foreground">No import error in the last 12 months.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-[13px] text-muted-foreground">
        This list only shows the rows. Contact support to correct old days. New days are correct.
      </p>
      {checks.length > 0 && (
        <section aria-labelledby="repeated-checks" className="space-y-2">
          <h2 id="repeated-checks" className="text-[17px] font-semibold text-foreground">Checks on a wrong day</h2>
          <ul className="space-y-2">
            {checks.map((row) => (
              <li key={row.opened_at_local} className={ROW_CLASS}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">
                    Check {row.check_ids.join(', ')}, opened {row.opened_at_local}
                  </p>
                  <p className="text-[13px] text-muted-foreground">
                    {row.day_count === 1
                      ? showDate(row.first_day)
                      : `${row.day_count} days, ${showDate(row.first_day)} to ${showDate(row.last_day)}`}
                  </p>
                </div>
                <p className="text-[14px] text-foreground shrink-0">
                  {row.is_lost
                    ? `${formatCurrency(row.total)} counts on no day`
                    : `${formatCurrency(row.extra_total)} too much in ${formatCurrency(row.total)}`}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {refunds.length > 0 && (
        <section aria-labelledby="refund-differences" className="space-y-2">
          <h2 id="refund-differences" className="text-[17px] font-semibold text-foreground">Refunds to check</h2>
          <ul className="space-y-2">
            {refunds.map((row) => (
              <li key={row.toast_payment_guid} className={ROW_CLASS}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">{showDate(row.payment_date)}</p>
                  <p className="text-[13px] text-muted-foreground">{REFUND_PROBLEMS[row.problem] ?? row.problem}</p>
                </div>
                <p className="text-[14px] text-foreground shrink-0">
                  Refund {formatCurrency(row.refund_amount)}, in your sales {formatCurrency(row.booked_amount ?? 0)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
