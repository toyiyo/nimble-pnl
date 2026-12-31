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
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/PageHeader';
import { ImportPayrollDialog } from '@/components/payroll-ledger/ImportPayrollDialog';
import { MatchWithdrawalDialog } from '@/components/payroll-ledger/MatchWithdrawalDialog';
import { MonthEndPayrollCard } from '@/components/payroll-ledger/MonthEndPayrollCard';
import { OldPayrollLines } from '@/components/payroll-ledger/OldPayrollLines';
import { PayrollDepartmentsCard } from '@/components/payroll-ledger/PayrollDepartmentsCard';
import { DANGER_CLASS, GHOST_CLASS, INPUT_CLASS, LABEL_CLASS, PRIMARY_CLASS } from '@/components/payroll-ledger/styles';

import { BookOpen, ShieldAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import {
  usePayrollDepartments,
  usePayrollImports,
  useReversePayrollImport,
  useSetupPayrollAccounts,
  type PayrollImportRow,
} from '@/hooks/usePayrollLedger';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

import { clearedState, formatDay, KIND_LABEL, openAmounts, payrollErrorText, RUN_LABEL } from '@/lib/payrollImport/labels';
import { providerLabel } from '@/lib/payrollImport/providers';
import { addDaysToDateStr } from '@/lib/restaurantClock';
import { formatCurrency } from '@/lib/utils';

const STATE_CHIP = {
  open: { label: 'Not cleared', className: 'bg-warning/10 text-warning-strong' },
  refund: { label: 'Refund due', className: 'bg-warning/10 text-warning-strong' },
  over: { label: 'Bank paid more', className: 'bg-destructive/10 text-destructive' },
  cleared: { label: 'Cleared', className: 'bg-success/10 text-success-strong' },
} as const;

const PAGE_SIZE = 50;

export default function PayrollLedger() {
  const { selectedRestaurant, loading: restaurantLoading } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id ?? null;
  const { hasCapability, hasAllCapabilities, isResolved } = usePermissions();
  const { today } = useRestaurantClock();
  const canView = hasAllCapabilities(['view:payroll', 'view:transactions']);
  const canEdit = canView && hasCapability('edit:transactions');

  const [limit, setLimit] = useState(PAGE_SIZE);
  const { data: payrolls, isLoading, error, refetch } = usePayrollImports(canView ? restaurantId : null, limit);
  const { data: departments, error: departmentsError } = usePayrollDepartments(canView ? restaurantId : null);
  const canSetUp = canEdit && hasCapability('edit:chart_of_accounts');
  const reverseImport = useReversePayrollImport(restaurantId);
  const setupAccounts = useSetupPayrollAccounts(restaurantId);
  const [importOpen, setImportOpen] = useState(false);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [undoRow, setUndoRow] = useState<PayrollImportRow | null>(null);
  // The user picks a date only when the month of the payroll is closed.
  const [undoDate, setUndoDate] = useState<string | null>(null);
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

  const closeUndo = () => {
    setUndoRow(null);
    setUndoDate(null);
  };

  const handleUndo = () => {
    if (!undoRow) return;
    reverseImport.mutate({ importId: undoRow.id, reason: 'The user undid the payroll import', date: undoDate ?? undefined }, {
      onSuccess: () => {
        toast.success('The payroll entry is reversed.');
        closeUndo();
      },
      onError: (cause) => {
        if ((cause as { code?: string }).code === 'LG002' && undoDate === null) setUndoDate(today);
        else toast.error(payrollErrorText(cause));
      },
    });
  };

  return (
    <div className="p-6 space-y-6">
      <PageHeader
        icon={BookOpen}
        iconVariant="blue"
        title="Payroll in the books"
        restaurantName={selectedRestaurant?.restaurant?.name}
        subtitle="Post each payroll and match its bank lines."
        actions={canEdit && (
          <div className="flex flex-wrap gap-2">
            {canSetUp && (
              <Button
                variant="ghost"
                onClick={handleSetup}
                disabled={setupAccounts.isPending}
                className={GHOST_CLASS}
              >
                Set up accounts
              </Button>
            )}
            <Button
              onClick={() => setImportOpen(true)}
              disabled={!departments}
              className={PRIMARY_CLASS}
            >
              <Upload className="h-4 w-4 mr-1.5" aria-hidden="true" />
              Import payroll
            </Button>
          </div>
        )}
      />

      <PagePurpose page="/payroll/books" />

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
            <p className="text-[13px] text-muted-foreground mt-1">{canSetUp && 'First, select Set up accounts. '}Then import a processed payroll from your payroll provider.</p>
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
                      {[providerLabel(row), RUN_LABEL[row.run_type]].filter(Boolean).join(' · ')} · Check date {formatDay(row.check_date)}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      onClick={() => setMatchId(row.id)}
                      aria-label={`Bank lines for check date ${formatDay(row.check_date)}`}
                      className="h-9 px-4 rounded-lg text-[13px] font-medium"
                    >
                      Bank lines
                    </Button>
                    {canEdit && row.matches.length === 0 && (
                      <Button
                        variant="ghost"
                        onClick={() => setUndoRow(row)}
                        aria-label={`Undo the payroll with check date ${formatDay(row.check_date)}`}
                        className={DANGER_CLASS}
                      >
                        Undo
                      </Button>
                    )}
                  </div>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  {openAmounts(row).filter(({ amount }) => amount !== 0).map(({ kind, amount, open }) => (
                    <div key={kind}>
                      <dt className="text-[13px] text-muted-foreground">{KIND_LABEL[kind]}</dt>
                      <dd className="text-[14px] font-medium text-foreground tabular-nums">
                        {formatCurrency(amount)}
                        <span className="ml-2 text-[13px] font-normal text-muted-foreground">
                          {open === 0 ? 'cleared' : `${formatCurrency(open)} open`}
                        </span>
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            );
          })}
        </ul>
        {payrolls && payrolls.length >= limit && (
          <Button variant="ghost" onClick={() => setLimit((current) => current + PAGE_SIZE)} className={GHOST_CLASS}>
            Show older payrolls
          </Button>
        )}
      </section>

      <MonthEndPayrollCard
        key={restaurantId}
        restaurantId={restaurantId}
        defaultMonth={addDaysToDateStr(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}
        canEdit={canEdit}
      />

      <PayrollDepartmentsCard
        restaurantId={restaurantId}
        departments={departments}
        error={departmentsError}
        canEdit={canSetUp}
      />

      <OldPayrollLines restaurantId={restaurantId} />

      <ImportPayrollDialog
        key={`import-${restaurantId}`}
        restaurantId={restaurantId}
        departments={(departments ?? []).map(({ name }) => name)}
        canAddDepartment={canSetUp}
        open={importOpen}
        onOpenChange={setImportOpen}
      />
      {matchRow && (
        <MatchWithdrawalDialog
          restaurantId={restaurantId}
          payroll={matchRow}
          payrolls={payrolls ?? []}
          canEdit={canEdit}
          onOpenChange={(open) => { if (!open) setMatchId(null); }}
        />
      )}
      <AlertDialog open={undoRow !== null} onOpenChange={(open) => { if (!open) closeUndo(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this payroll?</AlertDialogTitle>
            <AlertDialogDescription>
              The books get a reversal of the entry. You can import the same payroll again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {undoDate !== null && (
            <div className="space-y-1.5">
              <p role="alert" className="text-[13px] text-foreground">
                The month of this payroll is closed. Pick a date in an open month for the reversal.
              </p>
              <Label htmlFor="undo-date" className={LABEL_CLASS}>Reversal date</Label>
              <Input
                id="undo-date"
                type="date"
                value={undoDate}
                onChange={(event) => setUndoDate(event.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {/* The dialog stays open until the server accepts the date. */}
            <AlertDialogAction
              disabled={reverseImport.isPending || undoDate === ''}
              onClick={(event) => { event.preventDefault(); handleUndo(); }}
            >Undo payroll</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
