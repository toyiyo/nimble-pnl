import type { ReactNode } from 'react';

import { SearchableAccountSelector } from '@/components/banking/SearchableAccountSelector';
import type { PanelHeading } from '@/components/sales-posting/Panel';
import { FIELD, HELP_TEXT } from '@/components/sales-posting/styles';
import type { AccountChoice, useSalesPostingAccounts } from '@/hooks/useSalesPosting';
import { accountProblem } from '@/lib/salesPostingSetup';

export type AccountRow = NonNullable<ReturnType<typeof useSalesPostingAccounts>['data']>[number];

/** The props of MainAccountsSection and of CategoriesSection. */
export interface AccountsSectionProps {
  /** All rows of suggest_sales_posting_accounts. Each section takes its own. */
  accounts: AccountRow[];
  canEdit: boolean;
  isSaving: boolean;
  onSave: (choices: AccountChoice[]) => void;
  heading?: PanelHeading;
}

interface AccountChoiceRowProps {
  row: AccountRow;
  /** Safe for an HTML id. A qualifier can be raw JSON. */
  id: string;
  title: string;
  notes: (string | null)[];
  canEdit: boolean;
  onSave: (choices: AccountChoice[]) => void;
  action?: ReactNode;
}

export function AccountChoiceRow({ row, id, title, notes, canEdit, onSave, action }: Readonly<AccountChoiceRowProps>) {
  const problem = accountProblem(row);
  return (
    <li className="grid gap-2 p-4 sm:grid-cols-2 sm:items-center">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[14px] font-medium text-foreground break-words">{title}</label>
        {notes.filter(Boolean).map((note) => <p key={note} className={HELP_TEXT}>{note}</p>)}
        {problem && <p className="text-[13px] font-medium text-warning-strong">{problem}</p>}
      </div>
      <div className="flex items-center gap-2 min-w-0">
        <SearchableAccountSelector
          value={row.account_id ?? undefined}
          onValueChange={(accountId) => onSave([{ role: row.role, qualifier: row.qualifier, account_id: accountId }])}
          filterByTypes={row.allowed_types}
          disabled={!canEdit}
          triggerId={id}
          triggerClassName={`min-w-0 ${FIELD}`}
        />
        {action}
      </div>
    </li>
  );
}
