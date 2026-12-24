import { useState } from 'react';

import { CalendarClock } from 'lucide-react';

import { AccountField, LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { parseMoney } from '@/lib/loanPaymentSplit';
import { currentMonthInput } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';
import type { ScheduleInput, ScheduleKind } from '@/hooks/useMonthlyEntries';

const TEXT: Record<ScheduleKind, { title: string; description: string; debit: string; credit: string }> = {
  landlord_allowance: {
    title: 'Landlord allowance',
    description: 'One deferred balance and one entry each month',
    debit: 'Deferred balance account',
    credit: 'Account for the monthly amount',
  },
  loan_costs: {
    title: 'Loan costs', description: 'Spread the cost of the loan over its months',
    debit: 'Expense account', credit: 'Accumulated amortization account',
  },
  franchise_fee: {
    title: 'Franchise fee', description: 'Spread the fee over the franchise term',
    debit: 'Expense account', credit: 'Accumulated amortization account',
  },
  other: {
    title: 'Other schedule', description: 'Spread one amount over a number of months',
    debit: 'Account to debit', credit: 'Account to credit',
  },
};

interface AmortizationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: ScheduleKind;
  accounts: readonly LedgerAccountOption[];
  defaultDebitAccountId?: string;
  defaultCreditAccountId?: string;
  onSave: (schedule: ScheduleInput) => Promise<unknown>;
  isSaving: boolean;
}

export function AmortizationDialog({
  open, onOpenChange, kind, accounts, defaultDebitAccountId = '', defaultCreditAccountId = '', onSave, isSaving,
}: Readonly<AmortizationDialogProps>) {
  // One id for each open form: a retry saves the same schedule.
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [total, setTotal] = useState('');
  const [months, setMonths] = useState('');
  const [start, setStart] = useState(currentMonthInput());
  const [debit, setDebit] = useState(defaultDebitAccountId);
  const [credit, setCredit] = useState(defaultCreditAccountId);

  const text = TEXT[kind];
  const amount = parseMoney(total) ?? 0;
  const count = /^\d+$/.test(months) ? Number(months) : 0;
  const canSubmit = name.trim() !== '' && amount > 0 && count >= 1 && count <= 600
    && /^\d{4}-\d{2}$/.test(start) && debit !== '' && credit !== '' && debit !== credit;

  const submit = async () => {
    try {
      await onSave({
        id, kind, name: name.trim(), total_amount: amount, months: count, start_month: `${start}-01`,
        debit_account_id: debit, credit_account_id: credit, notes: null,
      });
      onOpenChange(false);
    } catch {
      // The mutation shows the message. The dialog keeps the typed values.
    }
  };

  return (
    <LedgerDialog
      open={open} onOpenChange={onOpenChange} icon={CalendarClock} title={text.title} description={text.description}
      submitLabel="Save schedule" canSubmit={canSubmit} isSaving={isSaving} onSubmit={submit}
    >
      {kind === 'landlord_allowance' && (
        <p className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[13px] text-foreground">
          Your tax preparer decides how to treat a landlord allowance. Ask them for the accounts and the number of months.
        </p>
      )}
      <TextField id="schedule-name" label="Name" value={name} onChange={setName} />
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField id="schedule-total" label="Total amount" money value={total} onChange={setTotal} />
        <TextField id="schedule-months" label="Number of months" value={months} onChange={setMonths} />
        <TextField id="schedule-start" label="First month" type="month" value={start} onChange={setStart} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <AccountField id="schedule-debit" label={text.debit} accounts={accounts} value={debit} onChange={setDebit} hint="Debit each month" />
        <AccountField id="schedule-credit" label={text.credit} accounts={accounts} value={credit} onChange={setCredit} hint="Credit each month" />
      </div>
      {amount > 0 && count > 0 && (
        <p className="text-[13px] text-muted-foreground">
          About {formatAssetCurrency(amount / count)} each month. The last month takes the difference.
        </p>
      )}
    </LedgerDialog>
  );
}
