import { Button } from '@/components/ui/button';

import { AlertTriangle } from 'lucide-react';

import type { DateCorrection, ExpenseDateCheck } from '@/lib/invoiceDateCheck';

import { formatDateOnlySafe } from '@/lib/dateOnly';

const DAYS_PER_MONTH = 30;
const MS_PER_DAY = 86_400_000;

/**
 * Whole calendar years from the date (YYYY-MM-DD) to today. Today is the date
 * plus ageDays. A 365.25-day year gives 1 for 2024-12-12 to 2026-12-12.
 */
function calendarYears(date: string, ageDays: number): number {
  const [year, month, day] = date.split('-').map(Number);
  const start = new Date(0);
  start.setUTCFullYear(year, month - 1, day);
  const today = new Date(start.getTime() + ageDays * MS_PER_DAY);
  const beforeAnniversary =
    today.getUTCMonth() + 1 < month || (today.getUTCMonth() + 1 === month && today.getUTCDate() < day);
  const years = today.getUTCFullYear() - year - (beforeAnniversary ? 1 : 0);
  // A confirm/old date is always more than one calendar year back.
  return Math.max(1, years);
}

function noteText(check: ExpenseDateCheck, date: string | undefined): string | null {
  const ageDays = check.ageDays ?? 0;
  if (check.level === 'note') {
    if (check.kind === 'future') return 'This date is in the future. Check the date.';
    return `This invoice is ${Math.floor(ageDays / DAYS_PER_MONTH)} months old. Check the date.`;
  }
  if (check.level === 'confirm' && date) {
    const formattedDate = formatDateOnlySafe(date);
    if (check.kind === 'future') {
      return `This invoice is dated ${formattedDate}, more than 1 year in the future. Check the year.`;
    }
    const years = calendarYears(date, ageDays);
    return `This invoice is dated ${formattedDate}, ${years} ${years === 1 ? 'year' : 'years'} ago. Check the year.`;
  }
  return null;
}

interface InvoiceDateNoteProps {
  /** Id for the aria-describedby of the date input. */
  id: string;
  check: ExpenseDateCheck;
  /** The current expense date (YYYY-MM-DD). The confirm text needs it. */
  date?: string;
  /** The OCR year correction. Only the Add expense form sends it. */
  correction?: DateCorrection | null;
  onUseSuggestedDate?: (date: string) => void;
}

/**
 * The date note under the expense date. The <output> wrapper (role status) stays
 * mounted, so a screen reader announces a change of its content.
 */
export function InvoiceDateNote({ id, check, date, correction, onUseSuggestedDate }: Readonly<InvoiceDateNoteProps>) {
  const text = noteText(check, date);
  const suggestedDate = check.level === 'confirm' ? check.suggestedDate : null;

  return (
    <output id={id} className="block col-span-full space-y-2 empty:hidden">
      {correction && (
        <p className="text-[13px] text-muted-foreground">
          {`Year read as ${correction.to.slice(0, 4)} from “${correction.raw}”.`}
        </p>
      )}
      {text && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-500" aria-hidden="true" />
            <p className="text-[13px] text-foreground">{text}</p>
          </div>
          {suggestedDate && onUseSuggestedDate && (
            <Button
              type="button"
              variant="outline"
              className="h-8 px-3 rounded-lg text-[13px] font-medium shrink-0"
              onClick={() => onUseSuggestedDate(suggestedDate)}
            >
              {`Use ${formatDateOnlySafe(suggestedDate)}`}
            </Button>
          )}
        </div>
      )}
    </output>
  );
}
