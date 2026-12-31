import { Link } from 'react-router-dom';

import { Calculator, ChevronRight } from 'lucide-react';

import { ACCOUNTING_HOME_PATH } from '@/components/AppSidebar.nav.data';
import { useAccountingPages } from '@/hooks/useAccountingGuide';

/** The way from the dashboard to each accounting page. On a phone the menu needs one more tap. */
export function AccountingLinkCard() {
  const { canOpenHome } = useAccountingPages();
  if (!canOpenHome) return null;
  return (
    <Link
      to={ACCOUNTING_HOME_PATH}
      className="group mb-6 flex items-center gap-3 rounded-xl border border-border/40 bg-background p-4 transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted/50">
        <Calculator className="h-5 w-5 text-foreground" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium text-foreground">Accounting</span>{' '}
        <span className="block text-[13px] text-muted-foreground">
          Profit and loss, loans, sales posting and month close. See what needs you now.
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}
