import { useState } from 'react';

import { SplitSquareHorizontal } from 'lucide-react';

import { LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { checkLoanSplit, parseMoney, principalFromParts } from '@/lib/loanPaymentSplit';
import { formatDay } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { LoanPaymentCandidate, LoanPaymentInput } from '@/hooks/useLoans';

interface LoanPaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidate: LoanPaymentCandidate;
  onSave: (payment: LoanPaymentInput) => Promise<unknown>;
  isSaving: boolean;
}

/** The parent gives this dialog a key for each bank line, so the fields start with its suggestion. */
export function LoanPaymentDialog({ open, onOpenChange, candidate, onSave, isSaving }: Readonly<LoanPaymentDialogProps>) {
  const [interest, setInterest] = useState(candidate.interest.toFixed(2));
  const [principal, setPrincipal] = useState(candidate.principal.toFixed(2));
  const [fees, setFees] = useState('');
  const [escrow, setEscrow] = useState('');
  const [statementBalance, setStatementBalance] = useState('');
  const [typedPrincipal, setTypedPrincipal] = useState(false);

  const split = {
    interest: parseMoney(interest),
    principal: parseMoney(principal),
    fees: parseMoney(fees),
    escrow: parseMoney(escrow),
  };
  const balance = parseMoney(statementBalance);
  const isReadable = Object.values(split).every((amount) => amount !== null) && balance !== null;
  const check = checkLoanSplit(candidate.payment_amount, {
    interest: split.interest ?? 0,
    principal: split.principal ?? 0,
    fees: split.fees ?? 0,
    escrow: split.escrow ?? 0,
  });

  // The principal follows the other parts until the user types it.
  const change = (part: 'interest' | 'fees' | 'escrow', text: string) => {
    ({ interest: setInterest, fees: setFees, escrow: setEscrow })[part](text);
    const amount = parseMoney(text);
    if (typedPrincipal || amount === null) return;
    const parts = { interest: split.interest ?? 0, fees: split.fees ?? 0, escrow: split.escrow ?? 0, [part]: amount };
    setPrincipal(principalFromParts(candidate.payment_amount, parts).toFixed(2));
  };

  const months = candidate.interest_months;
  let period = `The interest counts from ${formatDay(candidate.interest_from)}.`;
  if (months === 0) period = 'An earlier payment paid the interest of this month, so this payment has none.';
  else if (months !== null) period = `The interest is for ${months} ${months === 1 ? 'month' : 'months'} from ${formatDay(candidate.interest_from)}.`;

  const submit = async () => {
    try {
      await onSave({
        loanId: candidate.loan_id,
        transactionId: candidate.transaction_id,
        interest: split.interest ?? 0,
        principal: split.principal ?? 0,
        fees: split.fees ?? 0,
        escrow: split.escrow ?? 0,
        statementBalance: statementBalance.trim() === '' ? null : balance,
      });
      onOpenChange(false);
    } catch {
      // The mutation shows the message. The dialog keeps the typed amounts.
    }
  };

  return (
    <LedgerDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={SplitSquareHorizontal}
      title="Split the loan payment"
      description={`${candidate.lender}, ${formatDay(candidate.payment_date)}, ${formatAssetCurrency(candidate.payment_amount)}`}
      submitLabel="Post payment"
      canSubmit={isReadable && check.isBalanced}
      isSaving={isSaving}
      onSubmit={submit}
    >
      <p className="text-[13px] text-muted-foreground">
        These amounts are a calculation. If you have the statement from the lender, type its amounts. The statement is correct.
        {candidate.interest_from && ` ${period}`}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="loan-interest" label="Interest" money value={interest} onChange={(text) => change('interest', text)} />
        <TextField
          id="loan-principal" label="Principal" money value={principal}
          onChange={(text) => { setTypedPrincipal(true); setPrincipal(text); }}
        />
        {candidate.has_fee_account && (
          <TextField id="loan-fees" label="Fees" money value={fees} onChange={(text) => change('fees', text)} />
        )}
        {candidate.has_escrow_account && (
          <TextField id="loan-escrow" label="Escrow" money value={escrow} onChange={(text) => change('escrow', text)} />
        )}
        <TextField
          id="loan-statement-balance" label="Balance on the statement" money value={statementBalance}
          onChange={setStatementBalance} hint="Optional. The loan list shows a difference."
        />
      </div>
      {!isReadable && (
        <p role="alert" className="text-[13px] text-destructive">Type each amount in dollars and cents, for example 1250.75.</p>
      )}
      {isReadable && !check.isBalanced && (
        <p role="alert" className="text-[13px] text-destructive">
          {check.difference > 0
            ? `${formatAssetCurrency(check.difference)} of the payment has no part.`
            : `The parts are ${formatAssetCurrency(-check.difference)} more than the payment.`}
        </p>
      )}
    </LedgerDialog>
  );
}
