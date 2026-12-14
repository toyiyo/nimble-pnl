import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { PayPeriodPicker } from '@/components/payroll/PayPeriodPicker';
import { useEmployees } from '@/hooks/useEmployees';
import type { CommissionLinesResult } from '@/hooks/useCommissions';
import type { PayrollPeriod } from '@/utils/payrollPeriodParams';
import {
  buildCommissionPayouts,
  type PayoutGroup,
  type PayoutItem,
  type PayoutRow,
} from '@/lib/commissions/commissionPayouts';
import { formatCurrency } from '@/utils/payrollCalculations';
import { cn } from '@/lib/utils';

interface PayoutsTabProps {
  restaurantId: string | undefined;
  /** The page period from the URL (D9, F32). */
  period: PayrollPeriod;
  onPeriodChange: (period: PayrollPeriod) => void;
  /** The `get_commission_lines` result for the period. The page loads it. */
  data: CommissionLinesResult | undefined;
  /** Open the People tab. */
  onMatchNames: () => void;
}

const MONEY_CLASS = 'w-24 text-right tabular-nums';

function itemsText(count: number): string {
  return count === 1 ? '1 item' : `${count} items`;
}

/** The column names above the employee rows. Each row also has screen reader names for its numbers. */
function ColumnHeader() {
  return (
    <div
      aria-hidden="true"
      className="flex items-center justify-between gap-4 border-b border-border/40 bg-muted/30 px-4 py-2 text-[12px] font-medium text-muted-foreground"
    >
      <span className="hidden sm:inline sm:pl-6">Employee</span>
      <span className="flex items-center gap-4">
        <span className="w-20 text-right">Sold</span>
        <span className="w-24 text-right">Net sales</span>
        <span className="w-24 text-right">Commission</span>
      </span>
    </div>
  );
}

function ItemList({ id, items }: Readonly<{ id: string; items: PayoutItem[] }>) {
  return (
    <ul id={id} className="border-t border-border/40 bg-muted/30 px-4 py-2">
      {items.map((item) => (
        <li
          key={item.itemName}
          className="flex flex-col gap-1 py-1.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <span className="text-[13px] text-foreground sm:pl-6">{item.itemName}</span>
          <span className="flex items-center gap-4 text-[13px] text-muted-foreground">
            <span className="w-20 text-right tabular-nums">{item.quantity} sold</span>
            <span className={MONEY_CLASS}>
              {formatCurrency(item.netSalesCents)}
              <span className="sr-only"> net sales</span>
            </span>
            <span className={cn(MONEY_CLASS, 'text-foreground')}>
              {formatCurrency(item.cents)}
              <span className="sr-only"> commission</span>
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One row with a button that shows each item of the row (D9). */
function ExpandableRow({ row }: Readonly<{ row: PayoutRow }>) {
  const [open, setOpen] = useState(false);
  const itemsId = useId();
  return (
    <li className="border-b border-border/40 last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={itemsId}
        className="flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-muted/30 sm:flex-row sm:items-center sm:justify-between"
      >
        <span className="flex items-center gap-2 text-[14px] font-medium text-foreground">
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          )}
          {row.name}
        </span>
        <span className="flex items-center gap-4 text-[14px]">
          <span className="w-20 text-right tabular-nums text-muted-foreground">{itemsText(row.quantity)}</span>
          <span className={cn(MONEY_CLASS, 'text-muted-foreground')}>
            {formatCurrency(row.netSalesCents)}
            <span className="sr-only"> net sales</span>
          </span>
          <span className={cn(MONEY_CLASS, 'font-medium text-foreground')}>
            {formatCurrency(row.cents)}
            <span className="sr-only"> commission</span>
          </span>
        </span>
      </button>
      {open && <ItemList id={itemsId} items={row.items} />}
    </li>
  );
}

/** A folded group for the lines that payroll does not pay (D9). */
function FoldedGroup({ group }: Readonly<{ group: PayoutGroup }>) {
  const [open, setOpen] = useState(false);
  const rowsId = useId();
  return (
    <div className="rounded-xl border border-border/40 bg-background overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={rowsId}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30"
      >
        <span className="flex items-center gap-2">
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          )}
          <span>
            <span className="block text-[14px] font-medium text-foreground">{group.label}</span>
            {group.description && (
              <span className="block text-[13px] text-muted-foreground">{group.description}</span>
            )}
          </span>
        </span>
        <span className={cn(MONEY_CLASS, 'text-[14px] text-muted-foreground')}>
          {formatCurrency(group.cents)}
          <span className="sr-only"> commission</span>
        </span>
      </button>
      {open && (
        <ul id={rowsId} className="border-t border-border/40">
          {group.rows.map((row) => (
            <ExpandableRow key={row.key} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Payouts tab: the period picker, the no-match banner, the paid rows, the folded groups and the totals (D9). */
export function PayoutsTab({ restaurantId, period, onPeriodChange, data, onMatchNames }: Readonly<PayoutsTabProps>) {
  const { employees, loading, error, refetch } = useEmployees(restaurantId ?? null, { status: 'all' });
  const employeeNames = useMemo(() => new Map(employees.map((e) => [e.id, e.name])), [employees]);
  const payouts = useMemo(() => buildCommissionPayouts(data, employeeNames), [data, employeeNames]);

  let content;
  if (loading) {
    content = (
      <div className="space-y-2">
        <Skeleton className="h-12 w-full rounded-xl" />
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    );
  } else if (error) {
    content = (
      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted-foreground">
        <p role="alert">The employee names could not load.</p>
        <Button
          type="button"
          variant="ghost"
          onClick={() => void refetch()}
          className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          Try again
        </Button>
      </div>
    );
  } else {
    content = (
      <>
        {payouts.rows.length === 0 ? (
          <div className="rounded-xl border border-border/40 bg-muted/30 p-6">
            <p className="text-[14px] text-foreground">No paid commission in this period.</p>
          </div>
        ) : (
          <div className="rounded-xl border border-border/40 bg-background overflow-hidden">
            <ColumnHeader />
            <ul aria-label="Commission for each employee">
              {payouts.rows.map((row) => (
                <ExpandableRow key={row.key} row={row} />
              ))}
            </ul>
          </div>
        )}

        {payouts.groups.map((group) => (
          <FoldedGroup key={group.status} group={group} />
        ))}

        <div className="flex flex-col gap-1 rounded-xl border border-border/40 bg-muted/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-[14px] font-semibold text-foreground">Total paid</span>
          <span className="flex items-center gap-4 text-[14px]">
            <span className="w-20 text-right tabular-nums text-muted-foreground">{itemsText(payouts.totals.quantity)}</span>
            <span className={cn(MONEY_CLASS, 'text-muted-foreground')}>
              {formatCurrency(payouts.totals.netSalesCents)}
              <span className="sr-only"> net sales</span>
            </span>
            <span className={cn(MONEY_CLASS, 'font-semibold text-foreground')}>
              {formatCurrency(payouts.totals.cents)}
              <span className="sr-only"> commission</span>
            </span>
          </span>
        </div>
      </>
    );
  }

  const names = payouts.unmatchedNames;
  return (
    <div className="space-y-4">
      <PayPeriodPicker period={period} onChange={onPeriodChange} />

      {payouts.unmatchedCents > 0 && (
        <div className="flex flex-col gap-3 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <p className="text-[13px] text-foreground">
              {names} POS {names === 1 ? 'name has' : 'names have'} no match.{' '}
              {formatCurrency(payouts.unmatchedCents)} is not paid.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={onMatchNames}
            className="h-9 px-4 rounded-lg text-[13px] font-medium"
          >
            Match names
          </Button>
        </div>
      )}

      {content}
    </div>
  );
}
