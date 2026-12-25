import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';

import { AlertTriangle } from 'lucide-react';

import type { FinancialStatements } from '../../../../supabase/functions/_shared/accounting/ledgerReports';

import { formatCurrency } from '@/utils/pdfExport';
import { ExportDropdown } from './ExportDropdown';

interface StatementFrameProps {
  title: string;
  subtitle: string;
  isLoading: boolean;
  error: Error | null;
  statements: FinancialStatements | undefined;
  /** The check of this statement. It is zero when the books balance. */
  difference: number | undefined;
  onExportCSV: () => void;
  onExportPDF: () => void;
  children: ReactNode;
}

/** The header, the notices and the loading and error states of each statement. */
export function StatementFrame({
  title, subtitle, isLoading, error, statements, difference, onExportCSV, onExportPDF, children,
}: StatementFrameProps) {
  const uncategorized = statements?.uncategorized;
  return (
    <section className="rounded-xl border border-border/40 bg-background overflow-hidden" aria-label={title}>
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border/40">
        <div>
          <h2 className="text-[17px] font-semibold text-foreground">{title}</h2>
          <p className="text-[13px] text-muted-foreground mt-0.5">{subtitle}</p>
        </div>
        <div>
          <ExportDropdown onExportCSV={onExportCSV} onExportPDF={onExportPDF} isExporting={!statements} />
        </div>
      </header>
      <div className="p-4 sm:p-6 space-y-5">
        {isLoading && (
          <div className="space-y-2" aria-busy="true" aria-label={`${title} loads`}>
            {['a', 'b', 'c', 'd', 'e', 'f'].map((k) => <Skeleton key={k} className="h-9 w-full" />)}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-[13px] text-destructive">
            The statement did not load. {error.message}
          </div>
        )}
        {statements && !error && (
          <>
            {!!uncategorized?.txn_count && (
              <div role="status" className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
                <span className="flex items-center gap-2 text-[13px] text-foreground">
                  <AlertTriangle className="h-4 w-4 text-warning-strong shrink-0" aria-hidden="true" />
                  <span>
                    {uncategorized.txn_count} bank transaction{uncategorized.txn_count === 1 ? '' : 's'} ({formatCurrency(uncategorized.total_amount)}) in this
                    period {uncategorized.txn_count === 1 ? 'has' : 'have'} no category. These amounts are not in the statement.
                  </span>
                </span>
                <Link to="/banking" className="text-[13px] font-medium text-foreground underline whitespace-nowrap">
                  Review transactions
                </Link>
              </div>
            )}
            {!!difference && (
              <div role="alert" className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-[13px] text-destructive">
                The books do not balance. The difference is {formatCurrency(difference)}. A ledger entry has debits that do not equal its credits.
              </div>
            )}
            {children}
          </>
        )}
      </div>
    </section>
  );
}
