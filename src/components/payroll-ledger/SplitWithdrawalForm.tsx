import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import type { MatchKind, PayrollImportRow, WithdrawalSuggestion } from '@/hooks/usePayrollLedger';

import { toCents } from '@/lib/payrollImport/amounts';
import { formatDay, KIND_LABEL, openAmounts } from '@/lib/payrollImport/labels';
import { formatCurrency } from '@/lib/utils';

import { INPUT_CLASS, PRIMARY_CLASS } from './styles';

export interface Allocation {
  payroll_import_id: string;
  kind: MatchKind;
  amount: number;
}

interface SplitWithdrawalFormProps {
  line: WithdrawalSuggestion;
  /** The payroll of the dialog, then the payrolls near it. */
  payrolls: PayrollImportRow[];
  isPending: boolean;
  onMatch: (allocations: Allocation[]) => void;
}

/** One bank line can pay a part of one amount, or amounts of more than one payroll. */
export function SplitWithdrawalForm({ line, payrolls, isPending, onMatch }: SplitWithdrawalFormProps) {
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const parts = payrolls.flatMap((payroll) =>
    openAmounts(payroll)
      .filter(({ open }) => (line.is_deposit ? open < 0 : open > 0))
      .map(({ kind, open }) => ({ key: `${payroll.id}-${kind}`, payroll, kind: kind as MatchKind, open: Math.abs(open) })));
  // Some providers take their fee in the same line.
  if (!line.is_deposit) parts.push({ key: 'fees', payroll: payrolls[0], kind: 'fees', open: line.amount });

  const lineCents = Math.round(line.amount * 100);
  const entered = parts.map((part) => ({ ...part, cents: toCents(amounts[part.key] ?? '') }));
  const hasError = entered.some(({ cents, open }) => cents === null || cents < 0 || cents > Math.round(open * 100));
  // A line with only a fee needs a category on the Banking page, not a match.
  const paidPart = entered.find(({ kind, cents }) => kind !== 'fees' && cents);
  const rest = lineCents - entered.reduce((sum, { cents }) => sum + (cents ?? 0), 0);

  const statusText = () => {
    if (hasError) return 'An amount is not correct, or it is more than the open amount.';
    if (rest === 0 && !paidPart) return 'A line with only a fee needs a category on the Banking page.';
    return `${formatCurrency(rest / 100)} left to match`;
  };

  return (
    <div className="w-full space-y-3 pt-3 border-t border-border/40">
      {parts.map(({ key, payroll, kind, open }) => (
        <div key={key} className="flex items-center justify-between gap-3">
          <Label htmlFor={`split-${line.bank_transaction_id}-${key}`} className="text-[13px] text-foreground">
            {kind === 'fees' ? KIND_LABEL.fees : `${KIND_LABEL[kind]}, check date ${formatDay(payroll.check_date)}`}
            <span className="block text-muted-foreground">
              {kind === 'fees' ? 'Only when this line includes a fee. It is a cost.' : `${formatCurrency(open)} open`}
            </span>
          </Label>
          <Input
            id={`split-${line.bank_transaction_id}-${key}`}
            inputMode="decimal"
            placeholder="0.00"
            value={amounts[key] ?? ''}
            onChange={(event) => setAmounts((current) => ({ ...current, [key]: event.target.value }))}
            className={`${INPUT_CLASS} w-[130px] shrink-0`}
          />
        </div>
      ))}
      <div className="flex items-center justify-between gap-3">
        <p role="status" className={`text-[13px] ${hasError ? 'text-destructive' : 'text-muted-foreground'}`}>
          {statusText()}
        </p>
        <Button
          disabled={isPending || hasError || rest !== 0 || !paidPart}
          onClick={() => onMatch(entered.filter(({ cents }) => cents)
            .map(({ payroll, kind, cents }) => ({
              // The fee belongs to a payroll that this line pays. The line can pay a different one than the dialog shows.
              payroll_import_id: kind === 'fees' && paidPart ? paidPart.payroll.id : payroll.id,
              kind,
              amount: (cents ?? 0) / 100,
            })))}
          className={PRIMARY_CLASS}
        >
          Match the split
        </Button>
      </div>
    </div>
  );
}
