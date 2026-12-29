import { useRef } from 'react';
import { Link } from 'react-router-dom';

import { HELP_TEXT, OUTLINE_BUTTON } from '@/components/sales-posting/styles';
import { Button } from '@/components/ui/button';

import { Loader2, TriangleAlert } from 'lucide-react';

import type { StartDateCheck } from '@/hooks/useSalesPosting';
import { countOf, showDate } from '@/lib/salesPostingSetup';
import { formatCurrency } from '@/lib/utils';

interface StartDateNoticeProps {
  check: StartDateCheck;
  /** The date that the button offers, or null for no button. */
  suggestedDate: string | null;
  canEdit: boolean;
  onUseDate: (date: string) => void;
}

/** Tells the owner how many deposits can count two times from the date in the form. */
export function StartDateNotice({ check, suggestedDate, canEdit, onUseDate }: Readonly<StartDateNoticeProps>) {
  const box = useRef<HTMLDivElement>(null);
  // Each button here goes away after the click, so the box takes the focus.
  const withFocus = (action: () => void) => () => {
    box.current?.focus();
    action();
  };
  return (
    <div ref={box} tabIndex={-1} aria-live="polite" className="outline-none">
      {noticeOf({
        check: { ...check, retry: withFocus(check.retry) },
        suggestedDate,
        canEdit,
        onUseDate: (date) => withFocus(() => onUseDate(date))(),
      })}
    </div>
  );
}

function noticeOf({ check: { isLoading, hasError, deposits, retry }, suggestedDate, canEdit, onUseDate }: StartDateNoticeProps) {
  if (isLoading) {
    return (
      <p className={`${HELP_TEXT} flex items-center gap-2`}>
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        The page counts the deposits from this date.
      </p>
    );
  }
  if (hasError) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
        <p className="text-[13px] text-destructive">The page could not count the deposits from this date.</p>
        <Button type="button" variant="outline" className={OUTLINE_BUTTON} onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (!deposits) return null;
  if (deposits.count === 0) {
    return <p className={HELP_TEXT}>No deposit from this date is in a sales account. No sale counts two times.</p>;
  }
  const isOne = deposits.count === 1;
  return (
    <div className="space-y-3 rounded-lg border border-warning/30 bg-warning/10 p-3">
      <div className="flex gap-2">
        <TriangleAlert className="h-4 w-4 mt-0.5 shrink-0 text-warning-strong" aria-hidden="true" />
        <div className="space-y-1">
          <p className="text-[14px] font-medium text-foreground">
            {countOf(deposits.count, 'deposit')} from this date can count two times.
          </p>
          <p className="text-[13px] text-foreground">
            {isOne ? 'It is' : 'They are'} already in a sales account, with a total of {formatCurrency(deposits.total)}.
            The register gives the same sales again. A deposit that pays for days before this date is correct.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:pl-6">
        {canEdit && suggestedDate && (
          <Button type="button" variant="outline" className={OUTLINE_BUTTON} onClick={() => onUseDate(suggestedDate)}>
            Start on {showDate(suggestedDate)}
          </Button>
        )}
        <Link to="/banking" target="_blank" rel="noopener" className="text-[13px] text-foreground underline">
          Change the category on the Banks page (opens a new tab)
        </Link>
      </div>
    </div>
  );
}
