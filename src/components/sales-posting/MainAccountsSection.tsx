import { useId } from 'react';

import { AccountChoiceRow, type AccountsSectionProps } from '@/components/sales-posting/AccountChoiceRow';
import { Panel } from '@/components/sales-posting/Panel';
import { HELP_TEXT } from '@/components/sales-posting/styles';
import { SuggestedButton } from '@/components/sales-posting/SuggestedButton';
import { Button } from '@/components/ui/button';
import { isCategoryRow, keyOfAccount } from '@/lib/salesPostingSetup';
import { ACCOUNT_HELP } from '@/lib/salesPostingUi';

export function MainAccountsSection({
  accounts, canEdit, isSaving, onSave, onAdd, heading,
}: Readonly<AccountsSectionProps & { onAdd: (input: { role: string; qualifier: string }) => void }>) {
  const baseId = useId();
  const rows = accounts.filter((row) => !isCategoryRow(row));

  return (
    <Panel
      title="Main accounts"
      heading={heading}
      action={<SuggestedButton rows={rows} canEdit={canEdit} isSaving={isSaving} onSave={onSave} />}
    >
      <p className={`px-4 pt-4 ${HELP_TEXT}`}>Each amount of the day goes in one of these accounts.</p>
      <ul className="divide-y divide-border/40">
        {rows.map((row, index) => (
          <AccountChoiceRow
            key={keyOfAccount(row)}
            row={row}
            id={`${baseId}-${index}`}
            title={row.label}
            notes={[ACCOUNT_HELP[keyOfAccount(row)] ?? null]}
            canEdit={canEdit}
            onSave={onSave}
            action={canEdit && row.can_add && !row.account_id && !row.suggested_account_id && (
              <Button
                variant="outline"
                className="h-10 px-3 rounded-lg text-[13px] font-medium shrink-0"
                disabled={isSaving}
                onClick={() => onAdd({ role: row.role, qualifier: row.qualifier })}
                aria-label={`Add an account for ${row.label}`}
              >
                Add
              </Button>
            )}
          />
        ))}
      </ul>
    </Panel>
  );
}
