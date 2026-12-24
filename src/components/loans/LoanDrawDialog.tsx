import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { Plus, Trash2, Truck } from 'lucide-react';

import { BankLineField } from '@/components/assets/BankLineField';
import { ChoiceField, GHOST_BUTTON, LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { useOpenBankLines } from '@/hooks/useAssetLedger';
import { isAccumulatedAccount } from '@/hooks/useLedgerAccountOptions';
import { parseMoney } from '@/lib/loanPaymentSplit';
import { formatAssetCurrency } from '@/types/assets';
import type { AssetLedgerStatus } from '@/hooks/useAssetLedger';
import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';
import type { DrawInput, Loan } from '@/hooks/useLoans';

interface Line {
  key: string;
  /** "account:<id>" or "asset:<id>" */
  target: string;
  amount: string;
  description: string;
}

const newLine = (): Line => ({ key: crypto.randomUUID(), target: '', amount: '', description: '' });

interface LoanDrawDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loan: Loan;
  restaurantId: string;
  accounts: readonly LedgerAccountOption[];
  assets: readonly AssetLedgerStatus[];
  onSave: (draw: DrawInput) => Promise<unknown>;
  isSaving: boolean;
}

export function LoanDrawDialog({ open, onOpenChange, loan, restaurantId, accounts, assets, onSave, isSaving }: Readonly<LoanDrawDialogProps>) {
  // One id for each open form: a retry does not post a second draw.
  const [disbursementId] = useState(() => crypto.randomUUID());
  const [paidTo, setPaidTo] = useState<string>('vendors');
  const [date, setDate] = useState(loan.start_date);
  const [bankLineId, setBankLineId] = useState('');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const isBank = paidTo === 'bank';
  const { data: deposits = [], error: depositsError } = useOpenBankLines(restaurantId, 'in', open && isBank);

  const targets = [
    ...assets.filter((a) => a.has_asset_account).map((a) => ({ value: `asset:${a.asset_id}`, label: `Equipment: ${a.asset_name}` })),
    ...accounts
      .filter((a) => (a.account_type === 'asset' || a.account_type === 'expense') && !isAccumulatedAccount(a))
      .map((a) => ({ value: `account:${a.id}`, label: `${a.account_code} ${a.account_name}` })),
  ];
  const change = (key: string, part: Partial<Line>) =>
    setLines((old) => old.map((line) => (line.key === key ? { ...line, ...part } : line)));

  const used = lines.filter((line) => line.target !== '' || line.amount.trim() !== '');
  const linesOk = used.every((line) => line.target !== '' && (parseMoney(line.amount) ?? 0) > 0);
  const lineTotal = used.reduce((cents, line) => cents + Math.round((parseMoney(line.amount) ?? 0) * 100), 0) / 100;
  const deposit = deposits.find((d) => d.id === bankLineId);
  const total = lineTotal + (isBank ? deposit?.amount ?? 0 : 0);
  const canSubmit = linesOk && total > 0 && (isBank ? !!deposit : date !== '' && used.length > 0);

  const submit = async () => {
    try {
      await onSave({
        loanId: loan.loan_id,
        disbursementId,
        date: isBank && deposit ? deposit.transaction_date.slice(0, 10) : date,
        description,
        bankTransactionId: isBank ? bankLineId : undefined,
        lines: used.map((line) => {
          const [kind, id] = line.target.split(':');
          return {
            ...(kind === 'asset' ? { asset_id: id } : { account_id: id }),
            amount: parseMoney(line.amount) ?? 0,
            description: line.description.trim() || undefined,
          };
        }),
      });
      onOpenChange(false);
    } catch {
      // The mutation shows the message. The dialog keeps the typed values.
    }
  };

  return (
    <LedgerDialog
      open={open} onOpenChange={onOpenChange} icon={Truck} title="Record a draw"
      description={`Money that ${loan.lender} paid out`} submitLabel="Post draw"
      canSubmit={canSubmit} isSaving={isSaving} onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <ChoiceField
          id="draw-paid-to" label="The lender paid" value={paidTo} onChange={setPaidTo}
          options={[{ value: 'vendors', label: 'Vendors directly (no bank line)' }, { value: 'bank', label: 'Into the bank account' }]}
        />
        {isBank ? (
          <BankLineField id="draw-bank-line" label="Bank deposit" value={bankLineId} onChange={setBankLineId} lines={deposits} />
        ) : (
          <TextField id="draw-date" label="Date" type="date" value={date} onChange={setDate} />
        )}
      </div>
      {depositsError && <p role="alert" className="text-[13px] text-destructive">The bank deposits did not load. {depositsError.message}</p>}
      <TextField id="draw-description" label="Description" value={description} onChange={setDescription} placeholder="Optional" />

      <fieldset className="space-y-3">
        <legend className="text-[13px] font-semibold text-foreground">
          {isBank ? 'Costs that the lender kept from the deposit (optional)' : 'What the money paid for'}
        </legend>
        {lines.map((line, index) => (
          <div key={line.key} className="grid gap-3 rounded-xl border border-border/40 p-3 sm:grid-cols-[1fr_140px_auto] sm:items-end">
            <ChoiceField
              id={`draw-target-${line.key}`} label={`Line ${index + 1}: equipment or account`} value={line.target}
              onChange={(target) => change(line.key, { target })} options={targets} placeholder="Select"
            />
            <TextField id={`draw-amount-${line.key}`} label="Amount" money value={line.amount} onChange={(amount) => change(line.key, { amount })} />
            <Button
              type="button" variant="ghost" size="icon" className="text-destructive hover:text-destructive/80"
              aria-label={`Delete line ${index + 1}`} disabled={lines.length === 1}
              onClick={() => setLines((old) => old.filter((l) => l.key !== line.key))}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button type="button" variant="ghost" className={GHOST_BUTTON} onClick={() => setLines((old) => [...old, newLine()])}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> Add line
        </Button>
      </fieldset>
      <p className="text-[14px] font-medium text-foreground">The loan balance goes up by {formatAssetCurrency(total)}.</p>
    </LedgerDialog>
  );
}
