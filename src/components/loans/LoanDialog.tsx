import { useState } from 'react';

import { Landmark } from 'lucide-react';

import { AccountField, ChoiceField, LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { isAccumulatedAccount } from '@/hooks/useLedgerAccountOptions';
import { parseMoney } from '@/lib/loanPaymentSplit';
import { suggestLoanAccounts, type LoanStartValues } from '@/lib/loanStart';
import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';
import type { InterestMethod, Loan, LoanInput } from '@/hooks/useLoans';

const NO_ACCOUNT = 'none';
const METHODS: { value: InterestMethod; label: string }[] = [
  { value: 'monthly', label: 'One twelfth of the rate for each payment' },
  { value: '30/360', label: 'Daily, 30-day months (30/360)' },
  { value: 'actual/360', label: 'Daily, calendar days (actual/360)' },
  { value: 'actual/365', label: 'Daily, calendar days (actual/365)' },
];

interface LoanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loan: Loan | null;
  /** What a bank line already says about a new loan. */
  startValues?: LoanStartValues;
  /** The balance accounts of the other loans. */
  usedAccountIds?: readonly string[];
  accounts: readonly LedgerAccountOption[];
  defaultInterestAccountId?: string;
  onSave: (loan: LoanInput) => Promise<unknown>;
  isSaving: boolean;
}

export function LoanDialog({ open, onOpenChange, loan, startValues, usedAccountIds = [], accounts, defaultInterestAccountId, onSave, isSaving }: Readonly<LoanDialogProps>) {
  const [id] = useState(() => loan?.loan_id ?? crypto.randomUUID());
  const [suggested] = useState(() => suggestLoanAccounts(accounts, usedAccountIds));
  const [form, setForm] = useState({
    lender: loan?.lender ?? startValues?.lender ?? '',
    liability: loan?.liability_account_id ?? suggested.liability ?? '',
    interest: loan?.interest_account_id ?? defaultInterestAccountId ?? suggested.interest ?? '',
    fee: loan?.fee_account_id ?? NO_ACCOUNT,
    escrow: loan?.escrow_account_id ?? NO_ACCOUNT,
    start: loan?.start_date ?? '',
    rate: loan ? String(loan.annual_rate_pct) : '',
    method: (loan?.interest_method ?? 'monthly') as string,
    payment: (loan ? loan.payment_amount : startValues?.payment)?.toFixed(2) ?? '',
    bankText: loan?.bank_text ?? startValues?.bankText ?? '',
    opening: loan?.opening_principal ? loan.opening_principal.toFixed(2) : '',
    openingDate: loan?.opening_date ?? '',
    status: loan?.status ?? 'active',
  });
  const set = (key: keyof typeof form) => (value: string) => setForm((old) => ({ ...old, [key]: value }));

  const byType = (type: string) => accounts.filter((a) => a.account_type === type && !isAccumulatedAccount(a));
  const optional = (type: string) => [
    { value: NO_ACCOUNT, label: 'Not used' },
    ...byType(type).map((a) => ({ value: a.id, label: `${a.account_code} ${a.account_name}` })),
  ];

  const rate = /^\d{1,2}(\.\d{0,4})?$/.test(form.rate.trim()) ? Number(form.rate) : null;
  const payment = parseMoney(form.payment);
  const opening = parseMoney(form.opening);
  const canSubmit = form.lender.trim() !== '' && form.liability !== '' && form.interest !== '' && form.start !== ''
    && rate !== null && payment !== null && opening !== null && (opening === 0 || form.openingDate !== '');

  const submit = async () => {
    try {
      await onSave({
        id,
        lender: form.lender.trim(),
        liability_account_id: form.liability,
        interest_account_id: form.interest,
        fee_account_id: form.fee === NO_ACCOUNT ? null : form.fee,
        escrow_account_id: form.escrow === NO_ACCOUNT ? null : form.escrow,
        start_date: form.start,
        annual_rate_pct: rate ?? 0,
        interest_method: form.method as InterestMethod,
        payment_amount: payment || null,
        bank_text: form.bankText.trim() || null,
        opening_principal: opening ?? 0,
        opening_date: form.openingDate || null,
        status: form.status,
        notes: loan?.notes ?? null,
      });
      onOpenChange(false);
    } catch {
      // The mutation shows the message. The dialog keeps the typed values.
    }
  };

  return (
    <LedgerDialog
      open={open} onOpenChange={onOpenChange} icon={Landmark}
      title={loan ? 'Edit loan' : 'Add loan'} description="The lender, the accounts and the rate"
      submitLabel="Save loan" canSubmit={canSubmit} isSaving={isSaving} onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="loan-lender" label="Lender" value={form.lender} onChange={set('lender')} hint="The bank or the company that gave you the money." />
        <TextField id="loan-start" label="Start date" type="date" value={form.start} onChange={set('start')} hint="The day that you received the money." />
        <AccountField id="loan-liability" label="Loan balance account" accounts={byType('liability')} value={form.liability} onChange={set('liability')} hint="The category that shows what you owe." />
        <AccountField id="loan-interest-account" label="Interest account" accounts={byType('expense')} value={form.interest} onChange={set('interest')} hint="The category for the cost of the loan." />
        <TextField id="loan-rate" label="Annual rate (%)" value={form.rate} onChange={set('rate')} placeholder="7.5" />
        <ChoiceField id="loan-method" label="Interest calculation" value={form.method} onChange={set('method')} options={METHODS} hint="The loan agreement gives the method." />
        <TextField id="loan-payment" label="Usual payment" money value={form.payment} onChange={set('payment')} hint="Optional. Finds the bank line." />
        <TextField id="loan-bank-text" label="Text on the bank line" value={form.bankText} onChange={set('bankText')} hint="Optional. Empty uses the lender name." />
        <ChoiceField id="loan-fee-account" label="Fee account" value={form.fee} onChange={set('fee')} options={optional('expense')} />
        <ChoiceField id="loan-escrow-account" label="Escrow account" value={form.escrow} onChange={set('escrow')} options={optional('asset')} hint="Escrow is money that the lender keeps for you, for example for taxes." />
        <TextField id="loan-opening" label="Balance before this record" money value={form.opening} onChange={set('opening')} hint="For a loan from before these books: the balance on the last statement of the lender. The app needs it to calculate the interest. This does not post an entry." />
        <TextField id="loan-opening-date" label="Date of that balance" type="date" value={form.openingDate} onChange={set('openingDate')} />
        {loan && (
          <ChoiceField
            id="loan-status" label="Status" value={form.status} onChange={set('status')}
            options={[{ value: 'active', label: 'Active' }, { value: 'paid_off', label: 'Paid off' }]}
          />
        )}
      </div>
    </LedgerDialog>
  );
}
