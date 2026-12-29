import { Link } from 'react-router-dom';

import { Lightbulb } from 'lucide-react';

import { useAccountingPages, useAccountingSetup } from '@/hooks/useAccountingGuide';
import { usePermissions } from '@/hooks/usePermissions';

import { bankLineHint, hintText, type BankLineFacts } from '@/lib/accounting/bankLineHint';

/** One line of help next to the category of a bank line. It changes no data. */
export function BankLineHint({ lineId, ...facts }: Readonly<BankLineFacts & { lineId: string }>) {
  const kind = bankLineHint(facts);
  const { canOpen } = useAccountingPages();
  const { hasCapability } = usePermissions();
  const setup = useAccountingSetup({ enabled: kind === 'loan' || kind === 'card_deposit' });

  if (!kind || !hasCapability('edit:transactions')) return null;
  // Wait for the state, so the text does not change under the pointer.
  if (setup.isLoading) return null;
  const hint = hintText(kind, lineId, {
    hasLoan: setup.data?.has_loan ?? false,
    hasSalesPosting: setup.data?.has_sales_posting ?? false,
  });
  if (!hint || !canOpen(hint.page)) return null;

  return (
    <div role="note" className="flex items-start gap-2 rounded-lg border border-border/40 bg-muted/50 p-3 text-[13px] text-foreground">
      <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p>
        {hint.text}{' '}
        <Link to={hint.path} className="font-medium underline underline-offset-2">{hint.button}</Link>
      </p>
    </div>
  );
}

/** In the rule dialog. A split rule cannot follow the interest of a loan. */
export function SplitRuleNote() {
  const { canOpen } = useAccountingPages();
  return (
    <div role="note" className="flex items-start gap-2 rounded-lg border border-border/40 bg-muted/50 p-3 text-[13px] text-foreground">
      <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p>
        A rule splits each payment with the same percentages or the same amounts. A loan payment is different: the
        interest part changes each month.{' '}
        {canOpen('/loans') && (
          <>For a loan, <Link to="/loans?add=1" className="font-medium underline underline-offset-2">add the loan</Link> and the app splits each payment.</>
        )}
      </p>
    </div>
  );
}
