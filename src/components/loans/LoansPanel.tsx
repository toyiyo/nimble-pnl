import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { ChevronDown, ChevronRight, Landmark, Plus } from 'lucide-react';

import { GHOST_BUTTON, PRIMARY_BUTTON } from '@/components/assets/LedgerFormParts';
import { LoanActivityList } from '@/components/loans/LoanActivityList';
import { LoanDialog } from '@/components/loans/LoanDialog';
import { LoanDrawDialog } from '@/components/loans/LoanDrawDialog';
import { LoanPaymentDialog } from '@/components/loans/LoanPaymentDialog';
import { useAssetLedgerStatus } from '@/hooks/useAssetLedger';
import { useLedgerAccountOptions } from '@/hooks/useLedgerAccountOptions';
import { useLoans, useLoanBankLine } from '@/hooks/useLoans';
import type { LoanStartValues } from '@/lib/loanStart';
import { formatDay } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { Loan, LoanPaymentCandidate } from '@/hooks/useLoans';

/** Say when the loan record, the statement and the ledger do not agree. */
function loanWarnings(loan: Loan): string[] {
  const warnings: string[] = [];
  if (loan.statement_difference) {
    warnings.push(
      `The statement of ${formatDay(loan.statement_date)} shows ${formatAssetCurrency(loan.statement_balance)}. `
      + `The difference is ${formatAssetCurrency(Math.abs(loan.statement_difference))}.`,
    );
  }
  if (loan.loans_on_account === 1 && loan.ledger_balance !== loan.principal_balance) {
    warnings.push(
      `The account shows ${formatAssetCurrency(loan.ledger_balance)}. Look for an entry that did not go through this loan record.`,
    );
  }
  return warnings;
}

type LineNotice = 'no-match' | 'several' | 'missing' | 'error';
const LINE_NOTICES: Record<LineNotice, string> = {
  'no-match': 'This bank line does not fit a loan of your list, or its payment is already in the books.',
  several: 'This bank line fits more than one loan.',
  missing: 'The app did not find this bank line.',
  error: 'The bank line did not load.',
};

interface LoansPanelProps {
  restaurantId: string;
  canEdit: boolean;
  /** A link asks for the form, or for the split of one bank line. */
  start?: LoansStart | null;
  /** The panel used `start`, so a refresh must not use it again. */
  onStarted?: () => void;
}

export interface LoansStart {
  /** null: only open the form. */
  lineId: string | null;
}

export function LoansPanel({ restaurantId, canEdit, start = null, onStarted }: Readonly<LoansPanelProps>) {
  const { loans, candidates, isLoading, isRefreshingCandidates, error, saveLoan, recordDraw, recordPayment, undoActivity } = useLoans(restaurantId);
  const options = useLedgerAccountOptions(restaurantId);
  const { accounts, accountForRole } = options;
  const assets = useAssetLedgerStatus(restaurantId);
  const [editing, setEditing] = useState<Loan | 'new' | null>(null);
  const [drawLoan, setDrawLoan] = useState<Loan | null>(null);
  const [payment, setPayment] = useState<LoanPaymentCandidate | null>(null);
  const [openLoanId, setOpenLoanId] = useState<string | null>(null);
  const [startValues, setStartValues] = useState<LoanStartValues>();
  const [notice, setNotice] = useState<LineNotice | null>(null);
  const line = useLoanBankLine(restaurantId, start?.lineId ?? null);

  // After an error the list is empty, and that is not the same as "no loan".
  const isReady = !error && !options.error && !isLoading && !options.isLoading && !isRefreshingCandidates && !line.isLoading;
  useEffect(() => {
    if (!start || !isReady || !canEdit) return;
    const matches = candidates.filter((c) => c.transaction_id === start.lineId);
    if (matches.length === 1) setPayment(matches[0]);
    else if (matches.length > 1) setNotice('several');
    else if (start.lineId && line.error) setNotice('error');
    else if (start.lineId && !line.data) setNotice('missing');
    else if (start.lineId && loans.length > 0) setNotice('no-match');
    else {
      setStartValues(line.data ?? undefined);
      setEditing('new');
    }
    onStarted?.();
  }, [start, isReady, canEdit, candidates, loans.length, line.data, line.error, onStarted]);

  const openForm = (loan: Loan | 'new') => {
    setStartValues(undefined);
    setNotice(null);
    setEditing(loan);
  };

  if (isLoading) return <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>;
  const loadError = error ?? options.error;
  if (loadError) return <p role="alert" className="text-[14px] text-destructive">The loans did not load. {loadError.message}</p>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold text-foreground">Loans</h2>
          <p className="text-[13px] text-muted-foreground">What the business owes, and the split of each payment.</p>
        </div>
        {canEdit && (
          <Button className={PRIMARY_BUTTON} disabled={options.isLoading} onClick={() => openForm('new')}>
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" /> Add loan
          </Button>
        )}
      </div>

      {notice && (
        <div role={notice === 'error' ? 'alert' : 'status'} className="rounded-xl border border-warning/30 bg-warning/10 p-4 text-[13px] text-foreground">
          <p className="font-medium">{LINE_NOTICES[notice]}</p>
          {notice === 'no-match' && (
            <p>
              Select <strong>Edit</strong> on its loan, and fill in <strong>Usual payment</strong> or{' '}
              <strong>Text on the bank line</strong>. For a different loan, select <strong>Add loan</strong>.
            </p>
          )}
          {notice === 'several' && (
            <p>In <strong>Payments to split</strong>, find the correct loan and select <strong>Split</strong>.</p>
          )}
          {(notice === 'missing' || notice === 'error') && (
            <p>To type the values yourself, select <strong>Add loan</strong>.</p>
          )}
        </div>
      )}

      {candidates.length > 0 && (
        <section aria-label="Payments to split" className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
          <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
            <h3 className="text-[13px] font-semibold text-foreground">Payments to split ({candidates.length})</h3>
          </div>
          <ul className="divide-y divide-border/40">
            {candidates.map((c) => (
              <li key={`${c.loan_id}-${c.transaction_id}`} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground truncate">{c.description}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {c.lender}, {formatDay(c.payment_date)}. Suggested: {formatAssetCurrency(c.interest)} interest, {formatAssetCurrency(c.principal)} principal
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[14px] font-medium tabular-nums">{formatAssetCurrency(c.payment_amount)}</span>
                  {canEdit && (
                    <Button variant="outline" size="sm" disabled={isRefreshingCandidates} aria-label={`Split the payment of ${formatDay(c.payment_date)}`} onClick={() => setPayment(c)}>
                      Split
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {assets.error && (
        <p role="alert" className="text-[13px] text-destructive">The equipment list did not load. {assets.error.message}</p>
      )}

      {loans.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/40 p-8 text-center">
          <Landmark className="mx-auto mb-2 h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-[14px] font-medium text-foreground">No loan yet</p>
          <p className="text-[13px] text-muted-foreground">
            First, select Add loan. You need the lender, the start date and the yearly rate. They are in your loan agreement.
          </p>
          <p className="text-[13px] text-muted-foreground">
            The app then finds the payments in your bank lines, and splits each one into interest and principal.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => {
            const isOpen = openLoanId === loan.loan_id;
            return (
              <li key={loan.loan_id} className="rounded-xl border border-border/40 bg-background">
                <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button" className="flex items-center gap-2 text-left" aria-expanded={isOpen}
                    onClick={() => setOpenLoanId(isOpen ? null : loan.loan_id)}
                  >
                    {isOpen ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                    <span>
                      <span className="block text-[14px] font-medium text-foreground">
                        {loan.lender}
                        {loan.status === 'paid_off' && <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded-md bg-muted">Paid off</span>}
                      </span>
                      <span className="block text-[13px] text-muted-foreground">
                        {loan.annual_rate_pct}% since {formatDay(loan.start_date)}. Interest paid: {formatAssetCurrency(loan.interest_paid)}
                      </span>
                    </span>
                  </button>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[17px] font-semibold tabular-nums">{formatAssetCurrency(loan.principal_balance)}</span>
                    {canEdit && (
                      <>
                        <Button variant="outline" size="sm" aria-label={`Record a draw of ${loan.lender}`} disabled={options.isLoading || assets.isLoading} onClick={() => setDrawLoan(loan)}>Record a draw</Button>
                        <Button variant="ghost" size="sm" className={GHOST_BUTTON} aria-label={`Edit ${loan.lender}`} onClick={() => openForm(loan)}>Edit</Button>
                      </>
                    )}
                  </div>
                </div>
                {loanWarnings(loan).map((warning) => (
                  <p key={warning} className="mx-4 mb-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[13px] text-foreground">{warning}</p>
                ))}
                {isOpen && (
                  <div className="border-t border-border/40 p-4">
                    <LoanActivityList loanId={loan.loan_id} canEdit={canEdit} onUndo={undoActivity.mutateAsync} isUndoing={undoActivity.isPending} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <LoanDialog
          open onOpenChange={(open) => !open && setEditing(null)} loan={editing === 'new' ? null : editing} startValues={startValues}
          usedAccountIds={loans.map((loan) => loan.liability_account_id)}
          accounts={accounts} defaultInterestAccountId={accountForRole('loan_interest')}
          onSave={saveLoan.mutateAsync} isSaving={saveLoan.isPending}
        />
      )}
      {drawLoan && (
        <LoanDrawDialog
          open onOpenChange={(open) => !open && setDrawLoan(null)} loan={drawLoan} restaurantId={restaurantId}
          accounts={accounts} assets={assets.data ?? []} onSave={recordDraw.mutateAsync} isSaving={recordDraw.isPending}
        />
      )}
      {payment && (
        <LoanPaymentDialog
          key={payment.transaction_id} open onOpenChange={(open) => !open && setPayment(null)} candidate={payment}
          onSave={recordPayment.mutateAsync} isSaving={recordPayment.isPending}
        />
      )}
    </div>
  );
}
