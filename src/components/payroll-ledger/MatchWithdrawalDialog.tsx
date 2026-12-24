import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

import { Landmark } from 'lucide-react';
import { toast } from 'sonner';

import {
  useMatchPayrollWithdrawal,
  usePayrollWithdrawals,
  useUnmatchPayrollWithdrawal,
  type PayableKind,
  type PayrollImportRow,
  type WithdrawalSuggestion,
} from '@/hooks/usePayrollLedger';

import { formatDay, KIND_LABEL, openAmounts, payrollErrorText } from '@/lib/payrollImport/labels';
import { formatCurrency } from '@/lib/utils';

import { LedgerDialogHeader } from './LedgerDialogHeader';

interface MatchWithdrawalDialogProps {
  restaurantId: string;
  payroll: PayrollImportRow;
  canEdit: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MatchWithdrawalDialog({ restaurantId, payroll, canEdit, onOpenChange }: MatchWithdrawalDialogProps) {
  const { data: suggestions, isLoading, error } = usePayrollWithdrawals(restaurantId, payroll.id);
  const match = useMatchPayrollWithdrawal(restaurantId);
  const unmatch = useUnmatchPayrollWithdrawal(restaurantId);
  const [chosenKind, setChosenKind] = useState<Record<string, PayableKind>>({});
  const open = openAmounts(payroll);
  const openByKind = new Map(open.map(({ kind, amount }) => [kind, amount]));
  const isPending = match.isPending || unmatch.isPending;

  const handleMatch = (line: WithdrawalSuggestion) => {
    const chosen = chosenKind[line.bank_transaction_id];
    // An exact line pays each open amount in full. A different line pays a part of one amount.
    const allocations = line.kinds
      ? line.kinds.map((kind) => ({ payroll_import_id: payroll.id, kind, amount: openByKind.get(kind) ?? 0 }))
      : [{ payroll_import_id: payroll.id, kind: chosen, amount: line.amount }];
    match.mutate({ bankTransactionId: line.bank_transaction_id, allocations }, {
      onSuccess: () => toast.success('The withdrawal pays this payroll.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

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
          title="Match withdrawals"
          description={`Payroll with check date ${formatDay(payroll.check_date)}`}
        />
        <div className="px-6 py-5 space-y-5">
          <dl className="grid grid-cols-3 gap-3">
            {open.map(({ kind, amount }) => (
              <div key={kind}>
                <dt className="text-[13px] text-muted-foreground">{KIND_LABEL[kind]} open</dt>
                <dd className="text-[14px] font-medium text-foreground tabular-nums">{formatCurrency(amount)}</dd>
              </div>
            ))}
          </dl>

          {payroll.matches.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-[13px] font-semibold text-foreground">Matched withdrawals</h3>
              <ul className="space-y-2">
                {payroll.matches.map((item) => (
                  <li key={`${item.bank_transaction_id}-${item.kind}`} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border/40">
                    <span className="text-[14px] text-foreground">
                      {formatDay(item.entry_date)} · {KIND_LABEL[item.kind]} · {formatCurrency(item.amount)}
                    </span>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleUnmatch(item.bank_transaction_id)}
                        aria-label={`Undo the match of ${formatCurrency(item.amount)} on ${formatDay(item.entry_date)}`}
                        className="h-9 px-3 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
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
            <h3 className="text-[13px] font-semibold text-foreground">Withdrawals near the check date</h3>
            {isLoading && <Skeleton className="h-16 w-full rounded-xl" />}
            {error && <p role="alert" className="text-[13px] text-destructive">{payrollErrorText(error)}</p>}
            {suggestions?.length === 0 && (
              <p className="text-[13px] text-muted-foreground">There is no withdrawal that can pay this payroll.</p>
            )}
            <ul className="space-y-2">
              {suggestions?.map((line) => (
                <li key={line.bank_transaction_id} className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-border/40">
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-foreground truncate">{line.description}</p>
                    <p className="text-[13px] text-muted-foreground">
                      {formatDay(line.entry_day)} · {formatCurrency(line.amount)}
                      {line.kinds && ` · ${line.kinds.map((kind) => KIND_LABEL[kind]).join(' + ')}`}
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex items-center gap-2">
                      {!line.kinds && (
                        <Select
                          value={chosenKind[line.bank_transaction_id] ?? ''}
                          onValueChange={(kind) =>
                            setChosenKind((current) => ({ ...current, [line.bank_transaction_id]: kind as PayableKind }))}
                        >
                          <SelectTrigger
                            aria-label={`Amount that ${line.description} pays`}
                            className="h-9 w-[150px] text-[13px] bg-muted/30 border-border/40 rounded-lg"
                          >
                            <SelectValue placeholder="Part of…" />
                          </SelectTrigger>
                          <SelectContent>
                            {open.filter(({ amount }) => amount >= line.amount).map(({ kind }) => (
                              <SelectItem key={kind} value={kind}>{KIND_LABEL[kind]}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      <Button
                        onClick={() => handleMatch(line)}
                        disabled={isPending || (!line.kinds && !chosenKind[line.bank_transaction_id])}
                        aria-label={`Match ${formatCurrency(line.amount)} on ${formatDay(line.entry_day)}`}
                        className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                      >
                        Match
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
