import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { MonthClosePanel } from '@/components/banking/MonthClosePanel';
import { OldReconciledMarks } from '@/components/banking/OldReconciledMarks';
import { ReasonForm } from '@/components/banking/ReasonForm';
import { ReconciliationLineList } from '@/components/banking/ReconciliationLineList';

import { AlertTriangle, FileText } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import {
  useReconciliation, useReconciliationChanges, useReconciliationMutations, useReconciliationReports,
} from '@/hooks/useBankReconciliations';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

import type { ReconciliationDetail } from '@/hooks/useBankReconciliations';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/lib/utils';

function ReportBody({ report, isOwner, onUndone }: Readonly<{ report: ReconciliationDetail; isOwner: boolean; onUndone: () => void }>) {
  const { selectedRestaurant } = useRestaurantContext();
  const { undo } = useReconciliationMutations(selectedRestaurant?.restaurant_id);
  const { formatInstant } = useRestaurantClock();
  const [isUndoOpen, setIsUndoOpen] = useState(false);
  const cleared = report.lines.filter((l) => l.state !== 'uncleared');
  const uncleared = report.lines.filter((l) => l.state === 'uncleared');
  const totals: [string, number][] = [
    ['Start balance', report.start_balance],
    ['Cleared lines', report.cleared_total],
    ['Statement balance', report.end_balance],
    ['Open lines', report.uncleared_total],
    ['Balance in the books', report.ledger_balance],
  ];

  const handleUndo = async (reason: string) => {
    try {
      await undo.mutateAsync({ id: report.id, reason });
      onUndone();
    } catch {
      // The mutation shows the error.
    }
  };

  return (
    <div className="px-6 py-5 space-y-5">
      <dl className="rounded-xl border border-border/40 bg-muted/30 p-4 space-y-2">
        {totals.map(([label, value]) => (
          <div key={label} className="flex justify-between text-[14px]">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium text-foreground tabular-nums">{formatCurrency(value)}</dd>
          </div>
        ))}
      </dl>
      {report.completed_at && (
        <p className="text-[13px] text-muted-foreground">
          Completed by {report.completed_by_name ?? 'a former user'} on {formatInstant(report.completed_at, "MMM d, yyyy 'at' h:mm a")}.
        </p>
      )}
      {report.undo_reason && <p className="text-[13px] text-foreground">Undone. Reason: {report.undo_reason}</p>}

      <section className="space-y-2" aria-label="Open lines">
        <h3 className="text-[13px] font-semibold text-foreground">Open lines ({uncleared.length})</h3>
        {uncleared.length === 0
          ? <p className="text-[13px] text-muted-foreground">Each line of the books was on the statement.</p>
          : <ReconciliationLineList lines={uncleared} label="Open lines" className="h-40" />}
      </section>
      <section className="space-y-2" aria-label="Cleared lines">
        <h3 className="text-[13px] font-semibold text-foreground">Cleared lines ({cleared.length})</h3>
        {cleared.length > 0 && <ReconciliationLineList lines={cleared} label="Cleared lines" className="h-56" />}
      </section>

      {isOwner && report.status === 'completed' && (isUndoOpen ? (
        <ReasonForm confirmLabel="Confirm undo" isPending={undo.isPending} onConfirm={handleUndo} onCancel={() => setIsUndoOpen(false)} />
      ) : (
        <Button variant="ghost" className="text-[13px] text-destructive hover:text-destructive/80" onClick={() => setIsUndoOpen(true)}>
          Undo reconciliation
        </Button>
      ))}
    </div>
  );
}

/** The Reconciliation tab: changed lines, the month close and the saved reports. */
export function ReconciliationReport({ showMonthClose = true }: Readonly<{ showMonthClose?: boolean }>) {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const isOwner = selectedRestaurant?.role === 'owner';
  const { data: reports, isLoading, error } = useReconciliationReports(restaurantId);
  const { data: changes, error: changesError } = useReconciliationChanges(restaurantId);
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useReconciliation(openId);

  return (
    <div className="space-y-6">
      {changesError && (
        <p role="alert" className="text-[13px] text-destructive">
          The check for changed lines did not load: {changesError.message}
        </p>
      )}
      {!!changes?.length && (
        <div role="alert" className="rounded-xl bg-amber-500/10 border border-amber-500/20 p-4 space-y-2">
          <div className="flex items-center gap-2 text-[14px] font-medium text-foreground">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            The books changed after a reconciliation
          </div>
          <ul className="max-h-60 overflow-y-auto space-y-1 text-[13px] text-foreground">
            {changes.slice(0, 50).map((c, index) => (
              <li // Two changes can have the same date and text.
                key={`${c.reconciliation_id}-${c.entry_date}-${c.description}-${index}`}>
                {c.description}, {formatDateOnly(c.entry_date)}:{' '}
                {c.problem === 'new_line'
                  ? `${formatCurrency(c.current_amount)}, new after the reconciliation.`
                  : `${formatCurrency(c.cleared_amount)} on the statement, ${formatCurrency(c.current_amount)} in the books now.`}
                {c.balance_effect === 0 && ' The balance still agrees.'}
              </li>
            ))}
          </ul>
          {changes.length > 50 && <p className="text-[13px] text-foreground">And {changes.length - 50} more.</p>}
          <p className="text-[13px] text-muted-foreground">
            A new line or a change of the balance blocks the month close. Correct the entry, or undo and reconcile again.
          </p>
        </div>
      )}

      {/* The key drops an open form when the restaurant changes. */}
      {showMonthClose && <MonthClosePanel key={restaurantId} />}
      <OldReconciledMarks restaurantId={restaurantId} isOwner={isOwner} />

      <section className="rounded-xl border border-border/40 overflow-hidden" aria-label="Reconciliation reports">
        <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
          <h3 className="text-[13px] font-semibold text-foreground">Reconciliation reports</h3>
        </div>
        {error ? (
          <p role="alert" className="p-4 text-[13px] text-destructive">{error.message}</p>
        ) : isLoading ? (
          <div className="p-4 space-y-3" aria-busy="true"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
        ) : !reports?.length ? (
          <p className="p-8 text-center text-[14px] text-muted-foreground">No account is reconciled yet. Select Reconcile to start.</p>
        ) : (
          <ul>
            {reports.map((r) => (
              <li key={r.id} className="border-b border-border/40 last:border-b-0">
                <button
                  type="button"
                  onClick={() => setOpenId(r.id)}
                  aria-label={`View report: ${r.account_name}, ${formatDateOnly(r.statement_date)}`}
                  className="w-full flex items-center justify-between gap-4 p-4 text-left hover:bg-muted/30 transition-colors"
                >
                  <span>
                    <span className="block text-[14px] font-medium text-foreground">{r.account_name}</span>
                    <span className="block text-[13px] text-muted-foreground">{formatDateOnly(r.statement_date)}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    {r.status === 'undone' && <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">Undone</span>}
                    <span className="text-[14px] font-medium text-foreground tabular-nums">{formatCurrency(r.end_balance)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog open={!!openId} onOpenChange={(open) => { if (!open) setOpenId(null); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
                <FileText className="h-5 w-5 text-foreground" aria-hidden="true" />
              </div>
              <div className="text-left">
                <DialogTitle className="text-[17px] font-semibold text-foreground">{detail.data?.account_name ?? 'Reconciliation report'}</DialogTitle>
                <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                  {detail.data ? `Statement of ${formatDateOnly(detail.data.statement_date)}` : 'The saved report'}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          {detail.error && <p role="alert" className="px-6 py-5 text-[13px] text-destructive">{detail.error.message}</p>}
          {detail.isLoading && <div className="px-6 py-5" aria-busy="true"><Skeleton className="h-40 w-full" /></div>}
          {detail.data && <ReportBody key={detail.data.id} report={detail.data} isOwner={isOwner} onUndone={() => setOpenId(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
