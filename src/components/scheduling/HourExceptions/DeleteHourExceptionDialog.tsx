import { useRef } from 'react';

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

import { useHourExceptionMutations } from '@/hooks/useHourExceptions';

import type { HourException } from '@/lib/hourExceptions';
import { formatDateOnly } from '@/lib/dateOnly';

export interface DeleteHourExceptionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  exception: HourException | null;
  /** Called after the dialog closes on a successful delete, to move focus. */
  onDeleted?: () => void;
}

export function DeleteHourExceptionDialog({
  open,
  onOpenChange,
  restaurantId,
  exception,
  onDeleted,
}: Readonly<DeleteHourExceptionDialogProps>) {
  const { remove } = useHourExceptionMutations(restaurantId);
  const deletedRef = useRef(false);
  const dateText = exception ? formatDateOnly(exception.exception_date, 'EEE, MMM d, yyyy') : '';

  const handleConfirm = (event: React.MouseEvent) => {
    // Keep the dialog open until the delete succeeds.
    event.preventDefault();
    if (!exception || remove.isPending) return;
    remove.mutate(exception.id, {
      onSuccess: () => {
        deletedRef.current = true;
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        className="border-border/40"
        onCloseAutoFocus={(event) => {
          // The deleted row's trigger is gone, so move focus to a stable target.
          if (deletedRef.current) {
            deletedRef.current = false;
            event.preventDefault();
            onDeleted?.();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="text-[17px] font-semibold text-foreground">
            Delete exception?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-[13px] text-muted-foreground">
            {`This deletes the exception for ${dateText}. The normal hours apply on that day.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-9 px-4 rounded-lg text-[13px] font-medium">
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={handleConfirm}
            disabled={remove.isPending}
            className="h-9 px-4 rounded-lg bg-destructive text-destructive-foreground hover:bg-destructive/90 text-[13px] font-medium"
          >
            {remove.isPending ? 'Deleting…' : 'Delete'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
