import type { MouseEvent } from 'react';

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
import { buttonVariants } from '@/components/ui/button';

import type { ExpenseDateCheck } from '@/lib/invoiceDateCheck';

import { formatDateOnlySafe } from '@/lib/dateOnly';
import { cn } from '@/lib/utils';

/** The options of a save that the date confirm can start. */
export interface SaveOptions {
  /** True when the user confirmed the date in the dialog. */
  skipDateCheck?: boolean;
  /** The date to save in place of formData.issue_date. */
  issueDateOverride?: string;
}

interface ExpenseDateConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  check: ExpenseDateCheck;
  /** The current expense date (YYYY-MM-DD). */
  date: string;
  /** True while the save runs. All buttons are disabled. */
  isPending: boolean;
  /** Save with the suggested date. The parent closes the dialog after the save. */
  onUseSuggestedDate: (date: string) => void;
  /** Save with the current date. The parent closes the dialog after the save. */
  onKeepDate: () => void;
}

/**
 * The save confirm for an expense date more than 1 year from today.
 * The action buttons call preventDefault, because AlertDialogAction closes
 * the dialog at once. The parent closes it after the save succeeds.
 * Radix puts the first focus on Cancel, so Enter cannot save the old date.
 */
export function ExpenseDateConfirmDialog({
  open,
  onOpenChange,
  check,
  date,
  isPending,
  onUseSuggestedDate,
  onKeepDate,
}: Readonly<ExpenseDateConfirmDialogProps>) {
  const formattedDate = date ? formatDateOnlySafe(date) : '';
  const relativePhrase = check.kind === 'future' ? 'in the future' : 'ago';
  const suggestedDate = check.suggestedDate;

  const handleUse = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (suggestedDate) onUseSuggestedDate(suggestedDate);
  };

  const handleKeep = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    onKeepDate();
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-[17px] font-semibold text-foreground">Check the invoice date</AlertDialogTitle>
          <AlertDialogDescription className="text-[13px] text-muted-foreground">
            {`This invoice is dated ${formattedDate}. That is more than 1 year ${relativePhrase}. Is this date correct?`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={handleKeep}
            className={cn(buttonVariants({ variant: 'outline' }), 'text-foreground')}
          >
            {`Keep ${formattedDate}`}
          </AlertDialogAction>
          {suggestedDate && (
            <AlertDialogAction disabled={isPending} onClick={handleUse}>
              {`Use ${formatDateOnlySafe(suggestedDate)}`}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
