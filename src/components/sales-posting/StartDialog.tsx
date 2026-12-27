import type { ReactNode } from 'react';

import { HELP_TEXT, PRIMARY_BUTTON } from '@/components/sales-posting/styles';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';

import { Loader2 } from 'lucide-react';

import { countOf, showDate, type SetupStep } from '@/lib/salesPostingSetup';
import { cn } from '@/lib/utils';

interface StartDialogProps {
  /** The button that opens the dialog. The focus returns to it. */
  trigger: ReactNode;
  isOpen: boolean;
  startDate: string;
  depositCount: number;
  unfinishedSteps: SetupStep[];
  /** Why the owner cannot start now, or null. */
  blockedBy: string | null;
  isSaving: boolean;
  error: Error | null;
  onOpenChange: (isOpen: boolean) => void;
  onStart: () => void;
}

/** The last check before the start. It stays open while the save runs, and shows its error. */
export function StartDialog({
  trigger, isOpen, startDate, depositCount, unfinishedSteps, blockedBy, isSaving, error, onOpenChange, onStart,
}: Readonly<StartDialogProps>) {
  const isOff = isSaving || blockedBy !== null;
  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => !isSaving && onOpenChange(open)}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent className="max-h-[80vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-[17px] font-semibold text-foreground">Start sales posting on {showDate(startDate)}?</AlertDialogTitle>
          <AlertDialogDescription>
            From this day, your register gives the sales in your books. After a day posts, you cannot move the start
            date to a later day.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {(depositCount > 0 || unfinishedSteps.length > 0) && (
          <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-[13px] text-foreground">
            {depositCount > 0 && (
              <p>
                {countOf(depositCount, 'deposit')} can count two times. After the start, the Deposits tab shows what to
                do.
              </p>
            )}
            {unfinishedSteps.length > 0 && (
              <>
                <p>These steps are not done. A day that needs them does not post.</p>
                <ul className="list-disc pl-5">
                  {unfinishedSteps.map((step) => <li key={step.id}>{step.title}: {step.summary}</li>)}
                </ul>
              </>
            )}
          </div>
        )}
        {blockedBy && !isSaving && <p role="status" className={HELP_TEXT}>{blockedBy}</p>}
        {error && <p role="alert" className="text-[13px] text-destructive">The start did not save. {error.message}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSaving}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={cn(PRIMARY_BUTTON, 'aria-disabled:opacity-50')}
            // Not `disabled`: a new count turns the button off for a moment, and the focus must stay.
            aria-disabled={isOff}
            onClick={(event) => {
              event.preventDefault();
              if (!isOff) onStart();
            }}
          >
            {isSaving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden="true" />}
            Start sales posting
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
