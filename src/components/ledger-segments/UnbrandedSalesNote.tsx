import { Button } from '@/components/ui/button';

import type { LedgerSegment } from '@/hooks/useLedgerSegments';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

import { firstNameDay, kindWords, type SetupStepId } from '@/lib/accounting/segmentSetup';
import { monthNames } from '@/lib/accounting/segmentStatement';
import { formatDateOnly } from '@/lib/dateOnly';

interface UnbrandedSalesNoteProps {
  segments: readonly LedgerSegment[];
  /** YYYY-MM. Months with sales, but no sale has a brand. */
  months: readonly string[];
  canEdit: boolean;
  onOpenSetup: (step: SetupStepId) => void;
}

/**
 * A brand counts only for new entries, so an older month has sales with no brand. That
 * is no error, and this note must not look like one: no icon and no warning color.
 */
export function UnbrandedSalesNote({ segments, months, canEdit, onOpenSetup }: UnbrandedSalesNoteProps) {
  const { toBusinessDay } = useRestaurantClock();
  const words = kindWords(segments);
  const day = firstNameDay(segments, toBusinessDay);
  const isBeforeNames = day !== null && months.some((month) => month <= day.slice(0, 7));
  return (
    <div role="note" className="space-y-2 rounded-xl border border-border/40 bg-muted/30 p-4">
      <p className="text-[14px] font-medium text-foreground">The sales of {monthNames(months)} have no {words.one} yet</p>
      <p className="text-[13px] text-muted-foreground">
        {isBeforeNames && `You added the ${words.many} on ${formatDateOnly(day, 'MMMM d, yyyy')}, and they count only for new entries. `}
        This is not an error. The total is correct.{' '}
        {isBeforeNames && 'You can choose a later month. '}
        {!canEdit && `The owner or the accountant can apply the ${words.many} to past entries.`}
      </p>
      {canEdit && (
        <Button
          variant="outline" onClick={() => onOpenSetup(isBeforeNames ? 'check' : 'registers')}
          className="h-auto min-h-9 whitespace-normal px-4 py-2 rounded-lg text-[13px] font-medium"
        >
          {isBeforeNames ? `Apply the ${words.many} to past entries` : `Choose the registers of each ${words.one}`}
        </Button>
      )}
    </div>
  );
}
