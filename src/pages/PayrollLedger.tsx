import { useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/PageHeader';
import { ImportPayrollDialog } from '@/components/payroll-ledger/ImportPayrollDialog';
import { MatchWithdrawalDialog } from '@/components/payroll-ledger/MatchWithdrawalDialog';
import { MonthEndPayrollCard } from '@/components/payroll-ledger/MonthEndPayrollCard';

import { BookOpen, ShieldAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import {
  usePayrollImports,
  useReversePayrollImport,
  useSetupPayrollAccounts,
  type PayrollImportRow,
} from '@/hooks/usePayrollLedger';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

import { clearedState, formatDay, KIND_LABEL, openAmounts, payrollErrorText, RUN_LABEL } from '@/lib/payrollImport/labels';
import { addDaysToDateStr } from '@/lib/restaurantClock';
import { formatCurrency } from '@/lib/utils';

const STATE_CHIP = {
  open: { label: 'Not cleared', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
  over: { label: 'Bank paid more', className: 'bg-destructive/10 text-destructive' },
  cleared: { label: 'Cleared', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' },
} as const;

export default function PayrollLedger() {
  const { selectedRestaurant, loading: restaurantLoading } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id ?? null;
  const { hasCapability, hasAllCapabilities, isResolved } = usePermissions();
  const { today } = useRestaurantClock();
  const canView = hasAllCapabilities(['view:payroll', 'view:transactions']);
  const canEdit = canView && hasCapability('edit:transactions');

  const { data: payrolls, isLoading, error, refetch } = usePayrollImports(canView ? restaurantId : null);
  const reverseImport = useReversePayrollImport(restaurantId);
  const setupAccounts = useSetupPayrollAccounts(restaurantId);
  const [importOpen, setImportOpen] = useState(false);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [undoRow, setUndoRow] = useState<PayrollImportRow | null>(null);
  // Read the row from the list, so the dialog shows the open amounts after each match.
  const matchRow = payrolls?.find((row) => row.id === matchId);

  if (!isResolved || restaurantLoading) {
    return (
      <div className="p-6 space-y-4">
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (!restaurantId || !canView) {
    return (
      <div className="p-6">
        <div className="rounded-xl border border-border/40 bg-muted/30 p-8 text-center max-w-md mx-auto">
          <ShieldAlert className="h-6 w-6 text-muted-foreground mx-auto mb-2" aria-hidden="true" />
          <p className="text-[14px] font-medium text-foreground">
            {restaurantId ? 'You cannot open payroll in the books.' : 'Select a restaurant first.'}
          </p>
          {restaurantId && (
            <p className="text-[13px] text-muted-foreground mt-1">This page needs access to payroll and transactions.</p>
          )}
        </div>
      </div>
    );
  }

  const handleSetup = () => setupAccounts.mutate(undefined, {
    onSuccess: (count) => toast.success(count > 0 ? `${count} payroll accounts are set.` : 'All payroll accounts are already set.'),
    onError: (cause) => toast.error(payrollErrorText(cause)),
  });

  const handleUndo = () => {
    if (!undoRow) return;
    reverseImport.mutate({ importId: undoRow.id, reason: 'The user undid the payroll import' }, {
      onSuccess: () => toast.success('The payroll entry is reversed.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
    setUndoRow(null);
  };

  return (
    <div className="p-6 space-y-6">
      <PageHeader
        icon={BookOpen}
        iconVariant="blue"
        title="Payroll in the books"
        restaurantName={selectedRestaurant?.restaurant?.name}
        subtitle="Post each payroll and match its bank withdrawals."
        actions={canEdit && (
          <div className="flex flex-wrap gap-2">
            {hasCapability('edit:chart_of_accounts') && (
              <Button
                variant="ghost"
                onClick={handleSetup}
                disabled={setupAccounts.isPending}
                className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
              >
                Set up accounts
              </Button>
            )}
            <Button
              onClick={() => setImportOpen(true)}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              <Upload className="h-4 w-4 mr-1.5" aria-hidden="true" />
              Import payroll
            </Button>
          </div>
        )}
      />

      <section aria-label="Payrolls" className="space-y-3">
        {isLoading && <Skeleton className="h-32 w-full rounded-xl" />}
        {error && (
          <div role="alert" className="rounded-xl border border-border/40 p-4 flex items-center justify-between gap-3">
            <p className="text-[14px] text-destructive">{payrollErrorText(error)}</p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
          </div>
        )}
        {payrolls?.length === 0 && (
          <div className="rounded-xl border border-border/40 bg-muted/30 p-8 text-center">
            <p className="text-[14px] font-medium text-foreground">No payroll is in the books.</p>
            <p className="text-[13px] text-muted-foreground mt-1">Import a payroll journal from Gusto to start.</p>
          </div>
        )}
        <ul className="space-y-3">
          {payrolls?.map((row) => {
            const chip = STATE_CHIP[clearedState(row)];
            return (
              <li key={row.id} className="p-4 rounded-xl border border-border/40 bg-background space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-[14px] font-medium text-foreground">
                      {formatDay(row.period_start)} to {formatDay(row.period_end)}
                      <span className={`ml-2 text-[11px] px-1.5 py-0.5 rounded-md ${chip.className}`}>{chip.label}</span>
                    </p>
                    <p className="text-[13px] text-muted-foreground">
                      {RUN_LABEL[row.run_type]} · Check date {formatDay(row.check_date)}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      onClick={() => setMatchId(row.id)}
                      aria-label={`Withdrawals for check date ${formatDay(row.check_date)}`}
                      className="h-9 px-4 rounded-lg text-[13px] font-medium"
                    >
                      Withdrawals
                    </Button>
                    {canEdit && row.matches.length === 0 && (
                      <Button
                        variant="ghost"
                        onClick={() => setUndoRow(row)}
                        aria-label={`Undo the payroll with check date ${formatDay(row.check_date)}`}
                        className="h-9 px-3 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
                      >
                        Undo
                      </Button>
                    )}
                  </div>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {openAmounts(row).map(({ kind, amount }) => (
                    <div key={kind}>
                      <dt className="text-[13px] text-muted-foreground">{KIND_LABEL[kind]}</dt>
                      <dd className="text-[14px] font-medium text-foreground tabular-nums">
                        {formatCurrency(row[kind])}
                        <span className="ml-2 text-[13px] font-normal text-muted-foreground">
                          {amount === 0 ? 'cleared' : `${formatCurrency(amount)} open`}
                        </span>
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            );
          })}
        </ul>
      </section>

      <MonthEndPayrollCard
        key={restaurantId}
        restaurantId={restaurantId}
        defaultMonth={addDaysToDateStr(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}
        canEdit={canEdit}
      />

      <ImportPayrollDialog restaurantId={restaurantId} open={importOpen} onOpenChange={setImportOpen} />
      {matchRow && (
        <MatchWithdrawalDialog
          restaurantId={restaurantId}
          payroll={matchRow}
          canEdit={canEdit}
          onOpenChange={(open) => { if (!open) setMatchId(null); }}
        />
      )}
      <AlertDialog open={undoRow !== null} onOpenChange={(open) => { if (!open) setUndoRow(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this payroll?</AlertDialogTitle>
            <AlertDialogDescription>
              The books get a reversal of the entry. You can import the same payroll again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleUndo}>Undo payroll</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
