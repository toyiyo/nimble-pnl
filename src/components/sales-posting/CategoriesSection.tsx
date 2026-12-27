import { useId } from 'react';

import { AccountChoiceRow, type AccountsSectionProps } from '@/components/sales-posting/AccountChoiceRow';
import { Panel } from '@/components/sales-posting/Panel';
import { HELP_TEXT, OUTLINE_BUTTON, PRIMARY_BUTTON } from '@/components/sales-posting/styles';
import { SuggestedButton } from '@/components/sales-posting/SuggestedButton';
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
import { Button } from '@/components/ui/button';
import { categoryTitle, isCategoryRow, keyOfAccount, POST_NOW_DAYS } from '@/lib/salesPostingSetup';

interface CategoriesSectionProps extends AccountsSectionProps {
  /** Gets each saved choice: the category and its account. */
  onReset: (choices: Record<string, string>) => void;
}

/** The categories of the register. A category with no choice uses the main sales account. */
export function CategoriesSection({
  accounts, canEdit, isSaving, onSave, onReset, heading,
}: Readonly<CategoriesSectionProps>) {
  const baseId = useId();
  const rows = accounts
    .filter(isCategoryRow)
    .map((row) => ({ row, ...categoryTitle(row.qualifier, row.example_items) }));
  const withChoice = rows.filter(({ row }) => row.account_id);
  const hasMainAccount = accounts.some((row) => row.role === 'sales' && row.qualifier === '' && row.is_ready);

  const putAllInMain = () =>
    onReset(Object.fromEntries(withChoice.map(({ row }) => [row.qualifier, row.account_id!])));

  if (rows.length === 0) {
    return (
      <Panel title="Register categories" heading={heading}>
        <p className={`p-4 ${HELP_TEXT}`}>
          Your register sent no categories in the last 90 days. All sales go in the main sales account.
        </p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Register categories"
      heading={heading}
      action={
        <SuggestedButton rows={rows.map(({ row }) => row)} canEdit={canEdit} isSaving={isSaving} onSave={onSave} />
      }
    >
      <div className="space-y-3 px-4 pt-4">
        <p className={HELP_TEXT}>
          {withChoice.length === 0
            ? 'All categories go in the main sales account. Choose an account only for a category that you want to see on its own.'
            : 'A category with no choice goes in the main sales account.'}{' '}
          A sale that you or a rule put in a category on the POS Sales page keeps that category.
        </p>
        {canEdit && withChoice.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" className={OUTLINE_BUTTON} disabled={isSaving || !hasMainAccount}>
                  Put all in the main sales account
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent className="max-h-[80vh] overflow-y-auto">
                <AlertDialogHeader>
                  <AlertDialogTitle className="text-[17px] font-semibold text-foreground">Put all categories in the main sales account?</AlertDialogTitle>
                  <AlertDialogDescription>
                    These categories lose their own account. The next entries use the main sales account.
                    The Post now button also changes the entries of the last {POST_NOW_DAYS} days.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <ul className="list-disc pl-5 space-y-1 text-[14px] text-foreground">
                  {withChoice.map(({ row, title }) => <li key={row.qualifier} className="break-words">{title}</li>)}
                </ul>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction className={PRIMARY_BUTTON} onClick={putAllInMain}>Use the main account</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            {!hasMainAccount && <p className={HELP_TEXT}>Choose the Sales account first.</p>}
          </div>
        )}
      </div>
      <ul className="divide-y divide-border/40">
        {rows.map(({ row, title, detail }, index) => (
          <AccountChoiceRow
            key={keyOfAccount(row)}
            row={row}
            id={`${baseId}-${index}`}
            title={title}
            notes={[detail, row.account_id ? null : 'Uses the main sales account']}
            canEdit={canEdit}
            onSave={onSave}
          />
        ))}
      </ul>
    </Panel>
  );
}
