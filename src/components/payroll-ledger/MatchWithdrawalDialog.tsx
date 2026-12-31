import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

import { Landmark } from 'lucide-react';
import { toast } from 'sonner';

import {
  useMatchPayrollWithdrawal,
  usePayrollWithdrawals,
  useUnmatchPayrollWithdrawal,
  type PayrollImportRow,
  type WithdrawalSuggestion,
} from '@/hooks/usePayrollLedger';

import { formatDay, KIND_LABEL, openAmounts, payrollErrorText } from '@/lib/payrollImport/labels';
import { providerLabel } from '@/lib/payrollImport/providers';
import { daysBetweenDateStrs } from '@/lib/restaurantClock';
import { formatCurrency } from '@/lib/utils';

import { LedgerDialogHeader } from './LedgerDialogHeader';
import { SplitWithdrawalForm, type Allocation } from './SplitWithdrawalForm';
import { DANGER_CLASS, GHOST_CLASS, PRIMARY_CLASS } from './styles';

/** One bank line can pay payrolls with check dates that are this near. */
const NEAR_DAYS = 14;

interface MatchWithdrawalDialogProps {
  restaurantId: string;
  payroll: PayrollImportRow;
  payrolls: PayrollImportRow[];
  canEdit: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MatchWithdrawalDialog({ restaurantId, payroll, payrolls, canEdit, onOpenChange }: MatchWithdrawalDialogProps) {
  const [showAll, setShowAll] = useState(false);
  const { data: suggestions, isLoading, error } = usePayrollWithdrawals(restaurantId, payroll.id, showAll);
  const match = useMatchPayrollWithdrawal(restaurantId);
  const unmatch = useUnmatchPayrollWithdrawal(restaurantId);
  const [splitId, setSplitId] = useState<string | null>(null);
  const amounts = openAmounts(payroll);
  const hasOpenAmount = amounts.some(({ open }) => open !== 0);
  const nearPayrolls = [payroll, ...payrolls.filter((other) =>
    other.id !== payroll.id && Math.abs(daysBetweenDateStrs(payroll.check_date, other.check_date)) <= NEAR_DAYS)];
  const isPending = match.isPending || unmatch.isPending;

  // One bank line can pay more than one amount. "Undo" frees the full line.
  const matchedLines = new Map<string, PayrollImportRow['matches']>();
  for (const item of payroll.matches) {
    matchedLines.set(item.bank_transaction_id, [...(matchedLines.get(item.bank_transaction_id) ?? []), item]);
  }

  const handleMatch = (bankTransactionId: string, allocations: Allocation[]) => {
    match.mutate({ bankTransactionId, allocations }, {
      onSuccess: () => {
        setSplitId(null);
        toast.success('The bank line pays this payroll.');
      },
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

  const exactAllocations = (line: WithdrawalSuggestion): Allocation[] => amounts
    .filter(({ kind }) => line.kinds?.includes(kind))
    .map(({ kind, open }) => ({ payroll_import_id: payroll.id, kind, amount: Math.abs(open) }));

  const handleUnmatch = (bankTransactionId: string) => {
    unmatch.mutate({ bankTransactionId, reason: 'The user undid the payroll match' }, {
      onSuccess: () => toast.success('The match is undone.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <LedgerDialogHeader
          icon={Landmark}
          title="Match bank lines"
          description={`${providerLabel(payroll) ?? 'Payroll'}, payroll with check date ${formatDay(payroll.check_date)}`}
        />
        <div className="px-6 py-5 space-y-5">
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {amounts.map(({ kind, open }) => (
              <div key={kind}>
                <dt className="text-[13px] text-muted-foreground">{KIND_LABEL[kind]} open</dt>
                <dd className="text-[14px] font-medium text-foreground tabular-nums">{formatCurrency(open)}</dd>
              </div>
            ))}
          </dl>

          {payroll.matches.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-[13px] font-semibold text-foreground">Matched bank lines</h3>
              <ul className="space-y-2">
                {[...matchedLines].map(([bankTransactionId, parts]) => (
                  <li key={bankTransactionId} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border/40">
                    <span className="text-[14px] text-foreground">
                      {formatDay(parts[0].entry_date)}
                      {parts.map(({ kind, amount }) => ` · ${KIND_LABEL[kind]} ${formatCurrency(amount)}`)}
                    </span>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleUnmatch(bankTransactionId)}
                        aria-label={`Undo the match of the bank line on ${formatDay(parts[0].entry_date)}`}
                        className={DANGER_CLASS}
                      >
                        Undo
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-foreground">Bank lines that can pay this payroll</h3>
            {isLoading && <Skeleton className="h-16 w-full rounded-xl" />}
            {error && <p role="alert" className="text-[13px] text-destructive">{payrollErrorText(error)}</p>}
            {suggestions?.length === 0 && (
              <p className="text-[13px] text-muted-foreground">There is no bank line that can pay this payroll.</p>
            )}
            <ul className="space-y-2">
              {suggestions?.map((line) => (
                <li key={line.bank_transaction_id} className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-border/40">
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-foreground truncate">{line.description}</p>
                    <p className="text-[13px] text-muted-foreground">
                      {formatDay(line.entry_day)} · {line.is_deposit ? 'Deposit ' : ''}{formatCurrency(line.amount)}
                      {line.kinds && ` · ${line.kinds.map((kind) => KIND_LABEL[kind]).join(' + ')}`}
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="ghost"
                        aria-expanded={splitId === line.bank_transaction_id}
                        aria-label={`Split ${formatCurrency(line.amount)} on ${formatDay(line.entry_day)}`}
                        onClick={() => setSplitId((current) => (current === line.bank_transaction_id ? null : line.bank_transaction_id))}
                        className={GHOST_CLASS}
                      >
                        Split
                      </Button>
                      {line.kinds && (
                        <Button
                          onClick={() => handleMatch(line.bank_transaction_id, exactAllocations(line))}
                          disabled={isPending}
                          aria-label={`Match ${formatCurrency(line.amount)} on ${formatDay(line.entry_day)}`}
                          className={PRIMARY_CLASS}
                        >
                          Match
                        </Button>
                      )}
                    </div>
                  )}
                  {canEdit && splitId === line.bank_transaction_id && (
                    <SplitWithdrawalForm
                      line={line}
                      payrolls={nearPayrolls}
                      isPending={isPending}
                      onMatch={(allocations) => handleMatch(line.bank_transaction_id, allocations)}
                    />
                  )}
                </li>
              ))}
            </ul>
            {hasOpenAmount && !showAll && (
              <Button variant="ghost" onClick={() => setShowAll(true)} className={GHOST_CLASS}>Show all bank lines near this date</Button>
            )}
            {showAll && Boolean(suggestions?.length) && (
              <p className="text-[13px] text-muted-foreground">
                Use Split for a line with a different amount.{suggestions?.length === 90 && ' The list shows only 90 lines. The lines that match or have the name of the provider are first.'}
              </p>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
