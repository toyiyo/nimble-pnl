import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ReconciliationLineList } from '@/components/banking/ReconciliationLineList';

import { AlertTriangle, CheckCircle2, Loader2, Scale } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useChartOfAccounts } from '@/hooks/useChartOfAccounts';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import {
  useBankPostingRoles, useReconciliation, useReconciliationAccounts, useReconciliationMutations,
} from '@/hooks/useBankReconciliations';

import type { BankPostingRole, ReconciliationAccount, ReconciliationDetail } from '@/hooks/useBankReconciliations';

import { formatDateOnly, parseDateOnly, toDateOnlyString } from '@/lib/dateOnly';
import { parseAmount } from '@/lib/parseAmount';
import { cn, formatCurrency } from '@/lib/utils';

interface EnhancedReconciliationDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const LABEL = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const INPUT = 'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';
const PRIMARY = 'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';
const GHOST = 'h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground';

function Warning({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div role="alert" className="flex items-start gap-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[13px] text-foreground">
      <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

/** An account whose bank connection is deleted has no bank id. */
const accountKey = (account: ReconciliationAccount) => account.connected_bank_id ?? account.account_id;

function accountLabel(account: ReconciliationAccount) {
  const mask = account.account_mask ? ` ••••${account.account_mask}` : '';
  return `${account.institution_name}${mask}`;
}

/** The step before the lines: the account and the statement details. */
function SetupStep({ accounts, detail, onStarted, onClose }: Readonly<{
  accounts: ReconciliationAccount[];
  detail: ReconciliationDetail | undefined;
  onStarted: (id: string) => void;
  onClose: () => void;
}>) {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const { hasCapability } = usePermissions();
  const { today } = useRestaurantClock();
  const { accounts: chart, loading: isChartLoading } = useChartOfAccounts(restaurantId ?? null);
  const { data: roles, error: rolesError } = useBankPostingRoles(restaurantId);
  const { start, setPostingRole } = useReconciliationMutations(restaurantId);

  const [selectedKey, setSelectedKey] = useState('');
  const [date, setDate] = useState<Date | undefined>(() => (detail ? parseDateOnly(detail.statement_date) : undefined));
  const [balance, setBalance] = useState(() => detail?.end_balance.toFixed(2) ?? '');
  const [interest, setInterest] = useState(() => (detail?.interest_amount ? detail.interest_amount.toFixed(2) : ''));
  const [fee, setFee] = useState(() => (detail?.fee_amount ? detail.fee_amount.toFixed(2) : ''));

  // The account list can load after this step opens, so do not copy it to state.
  const account = accounts.find((a) => (detail ? a.account_id === detail.account_id : accountKey(a) === selectedKey));
  const isCard = account?.is_card ?? false;
  const balanceValue = parseAmount(balance);
  const interestValue = interest.trim() === '' ? 0 : parseAmount(interest);
  const feeValue = fee.trim() === '' ? 0 : parseAmount(fee);
  const amountsAreValid = balanceValue !== null && interestValue !== null && interestValue >= 0 && feeValue !== null && feeValue >= 0;

  // Interest and fees post to an account that the restaurant selects one time.
  const missingRoles: BankPostingRole[] = [];
  if (roles && (interestValue ?? 0) > 0 && !isCard && !roles.bank_interest_income) missingRoles.push('bank_interest_income');
  if (roles && ((feeValue ?? 0) > 0 || (isCard && (interestValue ?? 0) > 0)) && !roles.bank_fees) missingRoles.push('bank_fees');
  // Without the roles the form cannot say that an account is missing.
  const needsRoles = (interestValue ?? 0) > 0 || (feeValue ?? 0) > 0;
  const canSetRoles = hasCapability('edit:chart_of_accounts');

  const canStart = !!account && !account.problem && !!date && amountsAreValid && missingRoles.length === 0 && (!needsRoles || !!roles) && !start.isPending;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canStart || !date) return;
    try {
      onStarted(await start.mutateAsync({
        bankId: account.connected_bank_id, accountId: account.account_id, statementDate: toDateOnlyString(date), endBalance: balanceValue!, interest: interestValue!, fee: feeValue!,
      }));
    } catch {
      // The mutation shows the error. The form keeps the typed values.
    }
  };

  return (
    <form onSubmit={handleSubmit} className="px-6 py-5 space-y-5">
      <div className="space-y-2">
        <Label htmlFor="reconcile-account" className={LABEL}>Account</Label>
        <Select value={account ? accountKey(account) : ''} onValueChange={setSelectedKey} disabled={!!detail}>
          <SelectTrigger id="reconcile-account" className={INPUT}>
            <SelectValue placeholder="Select a bank or a card" />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((a) => (
              <SelectItem key={accountKey(a)} value={accountKey(a)}>{accountLabel(a)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {account && !account.problem && (
          <p className="text-[13px] text-muted-foreground">
            {account.last_statement_date
              ? `Starts at ${formatCurrency(account.last_end_balance)}, the end balance of ${formatDateOnly(account.last_statement_date)}.`
              : 'This is the first reconciliation, so it starts at $0.00. Clear all lines that the statement balance includes.'}
          </p>
        )}
      </div>
      {account?.problem && (
        <Warning>This bank needs its own ledger account of the correct type. Link it in the bank settings, then reconcile.</Warning>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="reconcile-date" className={LABEL}>Statement ending date</Label>
          <DatePicker
            id="reconcile-date"
            value={date}
            onChange={setDate}
            disabled={{ after: parseDateOnly(today) }}
            aria-label={`Select statement ending date${date ? `, ${formatDateOnly(toDateOnlyString(date))}` : ''}`}
            triggerClassName={cn(INPUT, 'w-full')} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="reconcile-balance" className={LABEL}>{isCard ? 'Balance owed' : 'Statement ending balance'}</Label>
          <Input id="reconcile-balance" inputMode="decimal" placeholder="0.00" value={balance} onChange={(e) => setBalance(e.target.value)} className={INPUT} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="reconcile-interest" className={LABEL}>{isCard ? 'Interest charged' : 'Interest earned'}</Label>
          <Input id="reconcile-interest" inputMode="decimal" placeholder="0.00" value={interest} onChange={(e) => setInterest(e.target.value)} className={INPUT} aria-describedby="reconcile-extra-help" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="reconcile-fee" className={LABEL}>Bank fees</Label>
          <Input id="reconcile-fee" inputMode="decimal" placeholder="0.00" value={fee} onChange={(e) => setFee(e.target.value)} className={INPUT} aria-describedby="reconcile-extra-help" />
        </div>
      </div>
      <p id="reconcile-extra-help" className="text-[13px] text-muted-foreground">
        Type interest and fees only when they are not in your books yet. They post when you finish.
      </p>

      {needsRoles && rolesError && <Warning>{rolesError.message}</Warning>}
      {missingRoles.map((role) => {
        const name = role === 'bank_fees' ? 'bank fees' : 'interest income';
        const options = chart.filter((c) => c.account_type === (role === 'bank_fees' ? 'expense' : 'revenue'));
        if (canSetRoles && !isChartLoading && options.length === 0) {
          return <Warning key={role}>Add an account for {name} to the chart of accounts first.</Warning>;
        }
        return canSetRoles ? (
          <div key={role} className="space-y-2">
            <Label htmlFor={`role-${role}`} className={LABEL}>Account for {name}</Label>
            <Select onValueChange={(accountId) => setPostingRole.mutate({ role, accountId })} disabled={setPostingRole.isPending || isChartLoading}>
              <SelectTrigger id={`role-${role}`} className={INPUT}><SelectValue placeholder="Select an account" /></SelectTrigger>
              <SelectContent>
                {options.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.account_code} {c.account_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <Warning key={role}>No account is set for {name}. Ask an owner or your accountant to set it.</Warning>
        );
      })}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" className={GHOST} onClick={onClose}>Close</Button>
        <Button type="submit" className={PRIMARY} disabled={!canStart}>{detail ? 'Save details' : 'Start'}</Button>
      </div>
    </form>
  );
}

function Total({ label, value, testId, strong }: Readonly<{ label: string; value: number; testId?: string; strong?: boolean }>) {
  return (
    <div>
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className={cn('text-[17px] font-semibold tabular-nums', strong ? 'text-destructive' : 'text-foreground')}>
        {formatCurrency(value)}
      </dd>
    </div>
  );
}

function MatchStep({ detail, onEdit, onFinished, onCancelled }: Readonly<{
  detail: ReconciliationDetail;
  onEdit: () => void;
  onFinished: () => void;
  onCancelled: () => void;
}>) {
  const { selectedRestaurant } = useRestaurantContext();
  const { setCleared, finish, cancel } = useReconciliationMutations(selectedRestaurant?.restaurant_id);
  const { mutate: mutateCleared } = setCleared;
  const { id } = detail;
  const busy = setCleared.isPending || finish.isPending || cancel.isPending;
  const agrees = detail.difference === 0;
  const uncleared = detail.lines.filter((l) => l.state === 'uncleared').map((l) => l.line_id);
  const cleared = detail.lines.filter((l) => l.state === 'cleared').map((l) => l.line_id);

  const handleToggle = useCallback((lineId: string, value: boolean) => {
    mutateCleared({ id, lineIds: [lineId], cleared: value });
  }, [id, mutateCleared]);

  const handleFinish = async () => {
    try {
      await finish.mutateAsync(id);
      onFinished();
    } catch {
      // The mutation shows the error and loads the new difference.
    }
  };
  const handleCancel = async () => {
    try {
      await cancel.mutateAsync(id);
      onCancelled();
    } catch {
      // The mutation shows the error.
    }
  };

  return (
    <div className="px-6 py-5 space-y-5">
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 rounded-xl border border-border/40 bg-muted/30 p-4">
        <Total label="Start balance" value={detail.start_balance} />
        <Total label="Cleared" value={detail.cleared_total} />
        <Total label="Statement balance" value={detail.end_balance} />
        <div aria-live="polite"><Total label="Difference" value={detail.difference} testId="reconciliation-difference" strong={!agrees} /></div>
      </dl>
      {detail.start_change !== 0 && (
        <Warning>
          A line from an earlier reconciliation changed the books by {formatCurrency(detail.start_change)}. Open the
          Reconciliation tab to find it.
        </Warning>
      )}
      {detail.adjustment_count > 0 && (
        <p className="text-[13px] text-muted-foreground">
          {detail.adjustment_count} automatic adjustments are in the list. They are not on a statement. Ask your
          accountant to reverse them.
        </p>
      )}

      {detail.lines.length === 0 ? (
        <p className="py-10 text-center text-[14px] text-muted-foreground">
          The books have no open line for this account through {formatDateOnly(detail.statement_date)}.
        </p>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[13px] text-muted-foreground">{cleared.length} of {detail.lines.length} lines cleared</p>
            <div>
              <Button variant="ghost" className={GHOST} disabled={busy || uncleared.length === 0} onClick={() => mutateCleared({ id, lineIds: uncleared, cleared: true })}>Clear all</Button>
              <Button variant="ghost" className={GHOST} disabled={busy || cleared.length === 0} onClick={() => mutateCleared({ id, lineIds: cleared, cleared: false })}>Clear none</Button>
            </div>
          </div>
          <ReconciliationLineList lines={detail.lines} label="Ledger lines" disabled={busy} onToggle={handleToggle} className="h-[38vh]" />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" className="h-9 px-4 text-[13px] text-destructive hover:text-destructive/80" disabled={busy} onClick={handleCancel}>
          Discard
        </Button>
        <div className="flex gap-2">
          <Button variant="ghost" className={GHOST} disabled={busy} onClick={onEdit}>Edit details</Button>
          <Button className={PRIMARY} disabled={!agrees || busy} onClick={handleFinish}>
            {finish.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" />}
            Finish
          </Button>
        </div>
      </div>
      {!agrees && (
        <p className="text-[13px] text-muted-foreground text-right">The difference must be $0.00 to finish. Your work is saved.</p>
      )}
    </div>
  );
}

export function EnhancedReconciliationDialog({ isOpen, onClose }: Readonly<EnhancedReconciliationDialogProps>) {
  const { selectedRestaurant } = useRestaurantContext();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [step, setStep] = useState<'setup' | 'match' | 'done'>('setup');

  const accountsQuery = useReconciliationAccounts(selectedRestaurant?.restaurant_id, isOpen);
  const detailQuery = useReconciliation(isOpen ? activeId : null);
  const accounts = accountsQuery.data ?? [];
  const inProgress = accounts.filter((a) => a.in_progress_id);

  const reset = useCallback(() => {
    setActiveId(null);
    setStep('setup');
  }, []);
  // A reconciliation belongs to one restaurant.
  useEffect(reset, [selectedRestaurant?.restaurant_id, reset]);

  const handleClose = () => {
    reset();
    onClose();
  };

  const error = accountsQuery.error ?? (activeId ? detailQuery.error : null);
  const isLoading = accountsQuery.isLoading || (!!activeId && detailQuery.isLoading);

  let body: React.ReactNode;
  if (error) {
    body = <div className="px-6 py-5"><Warning>{error.message}</Warning></div>;
  } else if (isLoading) {
    body = <div className="px-6 py-5 space-y-3" aria-busy="true"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-32 w-full" /></div>;
  } else if (accounts.length === 0) {
    body = (
      <p className="px-6 py-10 text-center text-[14px] text-muted-foreground">
        No bank or card is connected. Connect one on the Banking page, then reconcile it.
      </p>
    );
  } else if (step === 'done') {
    body = (
      <div className="px-6 py-10 text-center space-y-3" role="status">
        <CheckCircle2 className="h-10 w-10 mx-auto text-foreground" aria-hidden="true" />
        <p className="text-[17px] font-semibold text-foreground">The account agrees with the statement</p>
        <p className="text-[13px] text-muted-foreground">The report is in the Reconciliation tab.</p>
        <Button className={PRIMARY} onClick={handleClose}>Done</Button>
      </div>
    );
  } else if (step === 'match' && detailQuery.data) {
    body = (
      <MatchStep
        detail={detailQuery.data}
        onEdit={() => setStep('setup')}
        onFinished={() => setStep('done')}
        onCancelled={reset}
      />
    );
  } else {
    body = (
      <>
        {!activeId && inProgress.length > 0 && (
          <div className="px-6 pt-5 space-y-2">
            {inProgress.map((a) => (
              <button
                key={accountKey(a)}
                type="button"
                onClick={() => { setActiveId(a.in_progress_id); setStep('match'); }}
                className="w-full flex items-center justify-between p-3 rounded-xl border border-border/40 bg-background hover:border-border transition-colors text-left"
              >
                <span className="text-[14px] font-medium text-foreground">{accountLabel(a)}</span>
                <span className="text-[13px] text-muted-foreground">Continue</span>
              </button>
            ))}
          </div>
        )}
        <SetupStep
          key={`${selectedRestaurant?.restaurant_id}-${activeId}`}
          accounts={accounts}
          detail={activeId ? detailQuery.data : undefined}
          onStarted={(id) => { setActiveId(id); setStep('match'); }}
          onClose={handleClose}
        />
      </>
    );
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto p-0 gap-0 border-border/40">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <Scale className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div className="text-left">
              <DialogTitle className="text-[17px] font-semibold text-foreground">Reconcile an account</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                {step === 'match' && detailQuery.data
                  ? `${detailQuery.data.account_name}, statement of ${formatDateOnly(detailQuery.data.statement_date)}`
                  : 'Compare one statement with your books'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
