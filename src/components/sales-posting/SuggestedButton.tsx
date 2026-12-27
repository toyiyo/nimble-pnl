import type { AccountRow, AccountsSectionProps } from '@/components/sales-posting/AccountChoiceRow';
import { OUTLINE_BUTTON } from '@/components/sales-posting/styles';
import { Button } from '@/components/ui/button';
import { countOf, suggestedChoices } from '@/lib/salesPostingSetup';

type SuggestedButtonProps = Pick<AccountsSectionProps, 'canEdit' | 'isSaving' | 'onSave'> & { rows: AccountRow[] };

/** Saves each suggestion of the section with one click. */
export function SuggestedButton({ rows, canEdit, isSaving, onSave }: Readonly<SuggestedButtonProps>) {
  const suggestions = suggestedChoices(rows);
  if (!canEdit || suggestions.length === 0) return null;
  return (
    <Button variant="outline" className={OUTLINE_BUTTON} disabled={isSaving} onClick={() => onSave(suggestions)}>
      Use {countOf(suggestions.length, 'suggested account')}
    </Button>
  );
}
