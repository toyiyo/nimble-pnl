import { useState } from 'react';

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

import { useLoanActivity } from '@/hooks/useLoans';
import { formatDay } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { LoanActivity } from '@/hooks/useLoans';

interface LoanActivityListProps {
  loanId: string;
  canEdit: boolean;
  onUndo: (activity: LoanActivity) => void;
}

export function LoanActivityList({ loanId, canEdit, onUndo }: Readonly<LoanActivityListProps>) {
  const { data = [], isLoading, error } = useLoanActivity(loanId);
  const [toUndo, setToUndo] = useState<LoanActivity | null>(null);

  if (isLoading) return <Skeleton className="h-24 w-full" />;
  if (error) return <p role="alert" className="text-[13px] text-destructive">The history did not load. {error.message}</p>;
  if (data.length === 0) return <p className="text-[13px] text-muted-foreground">No draw and no payment has an entry yet.</p>;

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Date</TableHead>
            <TableHead>Entry</TableHead>
            <TableHead className="text-right">Interest</TableHead>
            <TableHead className="text-right">Principal</TableHead>
            <TableHead className="text-right">Balance</TableHead>
            {canEdit && <TableHead><span className="sr-only">Actions</span></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((row) => (
            <TableRow key={`${row.kind}-${row.activity_id}`}>
              <TableCell className="whitespace-nowrap text-[13px]">{formatDay(row.activity_date)}</TableCell>
              <TableCell className="text-[13px]">
                {row.description}
                {row.split_source === 'statement' && (
                  <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded-md bg-muted">From the statement</span>
                )}
              </TableCell>
              <TableCell className="text-right text-[13px] tabular-nums">{row.interest > 0 ? formatAssetCurrency(row.interest) : ''}</TableCell>
              <TableCell className="text-right text-[13px] tabular-nums">
                {row.kind === 'payment' ? `-${formatAssetCurrency(row.principal)}` : formatAssetCurrency(row.principal)}
              </TableCell>
              <TableCell className="text-right text-[13px] font-medium tabular-nums">{formatAssetCurrency(row.balance)}</TableCell>
              {canEdit && (
                <TableCell className="text-right">
                  {row.kind !== 'opening' && (
                    <Button
                      variant="ghost" size="sm" className="text-destructive hover:text-destructive/80"
                      aria-label={`Undo ${row.description} of ${formatDay(row.activity_date)}`} onClick={() => setToUndo(row)}
                    >
                      Undo
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <AlertDialog open={toUndo !== null} onOpenChange={(open) => !open && setToUndo(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this entry?</AlertDialogTitle>
            <AlertDialogDescription>
              The books keep the entry and add a reversal. {toUndo?.has_bank_line ? 'The bank line goes back to For Review.' : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (toUndo) onUndo(toUndo); }}>Undo entry</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
