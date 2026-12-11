import { Button } from '@/components/ui/button';

import { AlertTriangle } from 'lucide-react';

import type {
  DateCorrection,
  ExpenseDateCheck,
} from '../../../supabase/functions/_shared/invoiceDateCheck';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format YYYY-MM-DD as "Dec 3, 2005". Uses the integer parts, not new Date(string). */
function formatInvoiceDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

function noteText(check: ExpenseDateCheck, date: string | undefined): string | null {
  const ageDays = check.ageDays ?? 0;
  if (check.level === 'note') {
    if (check.kind === 'future') return 'This date is in the future. Check the date.';
    return `This invoice is ${Math.floor(ageDays / 30)} months old. Check the date.`;
  }
  if (check.level === 'confirm' && date) {
    const dated = formatInvoiceDate(date);
    if (check.kind === 'future') {
      return `This invoice is dated ${dated}, more than 1 year in the future. Check the year.`;
    }
    return `This invoice is dated ${dated}, ${Math.floor(ageDays / 365.25)} years ago. Check the year.`;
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
 * The date note under the expense date. The role="status" wrapper stays
 * mounted, so a screen reader announces a change of its content.
 */
export function InvoiceDateNote({ id, check, date, correction, onUseSuggestedDate }: InvoiceDateNoteProps) {
  const text = noteText(check, date);
  const suggestedDate = check.level === 'confirm' ? check.suggestedDate : null;

  return (
    <div id={id} role="status" className="col-span-full space-y-2 empty:hidden">
      {correction && (
        <p className="text-[13px] text-muted-foreground">
          {`Year read as ${correction.to.slice(0, 4)} from “${correction.raw}”.`}
        </p>
      )}
      {text && (
        <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20">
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
              {`Use ${formatInvoiceDate(suggestedDate)}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
