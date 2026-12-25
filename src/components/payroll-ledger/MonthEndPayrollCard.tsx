import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

import { toast } from 'sonner';

import {
  usePayrollAccrual,
  usePostPayrollAccrual,
  useReversePayrollAccrual,
  type AccrualDepartment,
} from '@/hooks/usePayrollLedger';

import { formatDay, outdatedText, payrollErrorText } from '@/lib/payrollImport/labels';
import { formatCurrency } from '@/lib/utils';

import { DANGER_CLASS, GHOST_CLASS, INPUT_CLASS, LABEL_CLASS, PRIMARY_CLASS } from './styles';

interface MonthEndPayrollCardProps {
  restaurantId: string;
  /** `YYYY-MM`. The page gives the last full month. */
  defaultMonth: string;
  canEdit: boolean;
}

interface AmountRow {
  department: string;
  wages: string;
  employer_taxes: string;
}

const toRows = (departments: AccrualDepartment[]): AmountRow[] => departments.map((row) => ({
  department: row.department,
  wages: row.wages.toFixed(2),
  employer_taxes: row.employer_taxes.toFixed(2),
}));

const isAmount = (text: string) => /^\d+(\.\d{1,2})?$/.test(text.trim());

export function MonthEndPayrollCard({ restaurantId, defaultMonth, canEdit }: MonthEndPayrollCardProps) {
  const [month, setMonth] = useState(defaultMonth);
  const { data, isLoading, error } = usePayrollAccrual(restaurantId, month ? `${month}-01` : '');
  const post = usePostPayrollAccrual(restaurantId);
  const reverse = useReversePayrollAccrual(restaurantId);
  const [rows, setRows] = useState<AmountRow[]>([]);
  const isPending = post.isPending || reverse.isPending;

  // The amounts in the books win over a new estimate. A refetch with equal data
  // keeps the same object (React Query shares it), so typed text stays.
  const initial = data?.posted ? data.posted_departments : data?.departments;
  useEffect(() => setRows(toRows(initial ?? [])), [initial]);
  const isValid = rows.length > 0 && rows.every((row) => isAmount(row.wages) && isAmount(row.employer_taxes));
  const setAmount = (index: number, field: 'wages' | 'employer_taxes', value: string) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, [field]: value } : row)));

  const handleNothingOwed = () => {
    post.mutate({ month: `${month}-01`, departments: [], estimate: data?.departments ?? [] }, {
      onSuccess: () => toast.success('The month has no unpaid payroll.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

  const handlePost = () => {
    const departments = rows.map((row) => ({
      department: row.department, wages: Number(row.wages), employer_taxes: Number(row.employer_taxes),
    }));
    post.mutate({ month: `${month}-01`, departments, estimate: data?.departments ?? [] }, {
      onSuccess: ({ action }) => toast.success(action === 'nothing_owed'
        ? 'The month has no unpaid payroll.'
        : 'The month end entry and its reversal are in the books.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

  const handleReverse = () => {
    reverse.mutate({ month: `${month}-01`, reason: 'The user undid the month end payroll entry' }, {
      onSuccess: () => toast.success('The month end entry is undone.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

  return (
    <section aria-labelledby="month-end-payroll" className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="month-end-payroll" className="text-[13px] font-semibold text-foreground">Days worked and not yet paid</h2>
          <p className="text-[13px] text-muted-foreground">This entry reverses on the first day of the next month.</p>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="accrual-month" className={LABEL_CLASS}>Month</Label>
          <Input
            id="accrual-month"
            type="month"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
            className={`${INPUT_CLASS} w-[170px]`}
          />
        </div>
      </div>
      <div className="p-4 space-y-4">
        {isLoading && <Skeleton className="h-20 w-full rounded-lg" />}
        {error && <p role="alert" className="text-[13px] text-destructive">{payrollErrorText(error)}</p>}
        {data && data.outdated_months.length > 0 && (
          <p role="alert" className="text-[13px] text-foreground p-2.5 rounded-lg bg-warning/10 border border-warning/20">
            {outdatedText(data.outdated_months)}
          </p>
        )}
        {data?.posted && (
          <p className="text-[13px] text-foreground">
            The books have an entry of {formatCurrency(data.posted_total ?? 0)} on {formatDay(data.month_end)}.
          </p>
        )}
        {data?.nothing_owed && (
          <p className="text-[13px] text-foreground">You recorded that no pay is owed at the end of this month.</p>
        )}
        {data?.basis === 'none' && <p className="text-[13px] text-muted-foreground">Import a payroll first. The estimate uses it.</p>}
        {data?.basis === 'stale' && data.last_period_end && (
          <p className="text-[13px] text-muted-foreground">
            The last regular payroll ends on {formatDay(data.last_period_end)}. Import the newer payrolls first.
          </p>
        )}
        {data?.basis === 'estimate' && rows.length === 0 && (
          <p className="text-[13px] text-muted-foreground">All days of this month are paid. No entry is necessary.</p>
        )}
        {data && rows.length > 0 && (
          <>
            {!data.posted && data.uses_daily_cost && (
              <p className="text-[13px] text-muted-foreground">
                Some days of this month have no payroll yet. The estimate uses the daily cost of the last payroll.
              </p>
            )}
            <div className="space-y-2">
              {rows.map((row, index) => (
                <fieldset key={row.department} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                  <legend className="sr-only">{row.department}</legend>
                  <span className="text-[14px] font-medium text-foreground" aria-hidden="true">{row.department}</span>
                  {(['wages', 'employer_taxes'] as const).map((field) => (
                    <div key={field} className="space-y-1">
                      <Label htmlFor={`accrual-${field}-${index}`} className={LABEL_CLASS}>
                        {field === 'wages' ? 'Wages' : 'Employer taxes'}
                      </Label>
                      <Input
                        id={`accrual-${field}-${index}`}
                        inputMode="decimal"
                        value={row[field]}
                        disabled={!canEdit}
                        aria-invalid={!isAmount(row[field])}
                        aria-describedby={isAmount(row[field]) ? undefined : 'accrual-error'}
                        onChange={(event) => setAmount(index, field, event.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                  ))}
                </fieldset>
              ))}
            </div>
            {!isValid && (
              <p id="accrual-error" role="alert" className="text-[13px] text-destructive">
                Each amount must be zero or more, with two decimals or less.
              </p>
            )}
          </>
        )}
        {canEdit && data && (
          <div className="flex flex-wrap justify-end gap-2">
            {(data.is_outdated || (!data.posted && !data.nothing_owed && (rows.length > 0 || data.basis === 'stale'))) && (
              <Button variant="ghost" onClick={handleNothingOwed} disabled={isPending} className={GHOST_CLASS}>
                Nothing is owed
              </Button>
            )}
            {data.posted && (
              <Button
                variant="ghost"
                onClick={handleReverse}
                disabled={isPending}
                className={DANGER_CLASS}
              >
                Undo entry
              </Button>
            )}
            {data.posted && data.departments.length > 0 && data.total !== data.posted_total && (
              <Button variant="ghost" onClick={() => setRows(toRows(data.departments))} className={GHOST_CLASS}>
                Use the estimate of {formatCurrency(data.total)}
              </Button>
            )}
            {rows.length > 0 && (
              <Button
                onClick={handlePost}
                disabled={isPending || !isValid}
                className={PRIMARY_CLASS}
              >
                {data.posted ? 'Update entry' : 'Post entry'}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
