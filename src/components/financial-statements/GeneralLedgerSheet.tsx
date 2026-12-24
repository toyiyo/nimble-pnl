import { useState } from 'react';
import { format } from 'date-fns';

import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

import { Download, Loader2 } from 'lucide-react';

import { GENERAL_LEDGER_VIEW_SIZE, ledgerClient, useGeneralLedgerPage } from '@/hooks/useFinancialStatements';
import { useToast } from '@/hooks/use-toast';

import { parseDateLocal } from '@/lib/dateUtils';
import { downloadCsvText } from '@/utils/csvExport';
import { formatCurrency } from '@/utils/pdfExport';
import { fetchGeneralLedger } from '../../../supabase/functions/_shared/accounting/ledgerReports';
import { LEDGER_START, type LedgerSelection } from './shared/ledgerSelection';
import { generalLedgerCsv } from './shared/statementExport';

interface GeneralLedgerSheetProps {
  selection: LedgerSelection;
  onClose: () => void;
}

const day = (value: string) => format(parseDateLocal(value), 'MMM d, yyyy');

export function GeneralLedgerSheet({ selection, onClose }: GeneralLedgerSheetProps) {
  const { query, title, note } = selection;
  const { toast } = useToast();
  const [page, setPage] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const { data: rows, isLoading, error } = useGeneralLedgerPage(query, page);
  const total = rows?.[0]?.total_count ?? 0;
  const manyAccounts = !query.accountId;
  const first = page * GENERAL_LEDGER_VIEW_SIZE;

  const handleExport = async () => {
    setIsExporting(true);
    try {
      downloadCsvText(generalLedgerCsv(await fetchGeneralLedger(ledgerClient, query)), `general-ledger-${query.end}.csv`);
    } catch (e) {
      toast({ title: 'Export failed', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="w-full sm:max-w-3xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="text-[17px]">{title}</SheetTitle>
          <SheetDescription className="text-[13px]">
            {query.start === LEDGER_START ? `Ledger lines through ${day(query.end)}` : `Ledger lines from ${day(query.start)} to ${day(query.end)}`}
            {note ? `. ${note}` : ''}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          {isLoading && <div role="status" aria-label="The ledger lines load"><Skeleton className="h-40 w-full" /></div>}
          {error && <p role="alert" className="text-[13px] text-destructive">The lines did not load. {error.message}</p>}
          {rows && rows.length === 0 && <p className="text-[13px] text-muted-foreground">There are no ledger lines in this period.</p>}
          {rows && rows.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead className="text-right">Debit</TableHead>
                      <TableHead className="text-right">Credit</TableHead>
                      <TableHead className="text-right">{manyAccounts ? 'Account balance' : 'Balance'}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.line_id} className="text-[13px]">
                        <TableCell className="whitespace-nowrap">{day(row.entry_date)}</TableCell>
                        <TableCell>
                          <span className="block">{row.description}</span>
                          <span className="block text-[11px] text-muted-foreground">
                            {manyAccounts && `${row.account_code} ${row.account_name} · `}{row.entry_number}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{Number(row.debit) ? formatCurrency(row.debit) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">{Number(row.credit) ? formatCurrency(row.credit) : '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCurrency(row.running_balance)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-muted-foreground">Lines {first + 1} to {first + rows.length} of {total}</span>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={handleExport} disabled={isExporting}>
                    {isExporting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
                    Export CSV
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setPage(page - 1)} disabled={page === 0}>Previous</Button>
                  <Button variant="outline" size="sm" onClick={() => setPage(page + 1)} disabled={first + rows.length >= total}>Next</Button>
                </div>
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
