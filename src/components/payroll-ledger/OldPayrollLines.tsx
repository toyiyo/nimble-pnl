import { useOldPayrollLines } from '@/hooks/usePayrollLedger';

import { formatDay, KIND_LABEL, payrollErrorText } from '@/lib/payrollImport/labels';
import { formatCurrency } from '@/lib/utils';

const VISIBLE_LINES = 50;

/** Read-only. It has no action, because a change of old entries needs the owner. */
export function OldPayrollLines({ restaurantId }: { restaurantId: string }) {
  const { data: lines, error } = useOldPayrollLines(restaurantId);

  if (error) {
    return <p role="alert" className="text-[13px] text-destructive">{payrollErrorText(error)}</p>;
  }
  // Most restaurants have no such line. A placeholder would only move the page.
  if (!lines?.length) return null;

  return (
    <section aria-labelledby="old-payroll-lines" className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h2 id="old-payroll-lines" className="text-[13px] font-semibold text-foreground">Payroll bank lines in a cost account</h2>
        <p className="text-[13px] text-muted-foreground">
          {lines[0].total_count} lines, {formatCurrency(lines[0].total_amount)}. These lines count tips as wages and employee
          taxes as an employer cost. This list changes nothing.
        </p>
      </div>
      <ul className="p-4 space-y-2">
        {lines.slice(0, VISIBLE_LINES).map((line) => (
          <li key={`${line.bank_transaction_id}-${line.account_name}`} className="flex items-center justify-between gap-3 text-[13px]">
            <span className="min-w-0">
              <span className="block text-foreground truncate">{line.description}</span>
              <span className="text-muted-foreground">
                {formatDay(line.entry_date)} · {line.account_name}
                {line.line_kind && ` · ${KIND_LABEL[line.line_kind]}`}
              </span>
            </span>
            <span className="text-foreground tabular-nums">{formatCurrency(line.amount)}</span>
          </li>
        ))}
        {lines[0].total_count > VISIBLE_LINES && (
          <li className="text-[13px] text-muted-foreground">{lines[0].total_count - VISIBLE_LINES} more lines are not in this list.</li>
        )}
      </ul>
    </section>
  );
}
