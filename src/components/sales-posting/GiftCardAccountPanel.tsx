import { Panel } from '@/components/sales-posting/Panel';
import { HELP_TEXT, OUTLINE_BUTTON } from '@/components/sales-posting/styles';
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
import type { GiftCardAccountPreview } from '@/hooks/useSalesPosting';
import { formatCurrency } from '@/lib/utils';

interface GiftCardAccountPanelProps {
  preview: GiftCardAccountPreview;
  isSaving: boolean;
  onRetire: (previewToken: string) => void;
}

/** Owner only. It shows what uses the old account before the owner turns it off. */
export function GiftCardAccountPanel({ preview, isSaving, onRetire }: Readonly<GiftCardAccountPanelProps>) {
  const rows = [
    { label: 'Lines in your books', count: preview.ledger_lines, total: preview.ledger_balance },
    { label: 'Register sales', count: preview.categorized_sales, total: preview.sales_total },
    { label: 'Bank lines', count: preview.categorized_bank_lines, total: preview.bank_total },
  ];

  return (
    <Panel title="Old account: Gift Card Redemptions">
      <div className="p-4 space-y-4">
        <p className={HELP_TEXT}>
          This account counts a redeemed gift card as a sale. A redemption is a payment, so it must reduce what you owe
          on gift cards.
        </p>
        <dl className="space-y-1">
          {rows.map(({ label, count, total }) => (
            <div key={label} className="flex justify-between gap-4 text-[14px]">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-foreground">{count} · {formatCurrency(total)}</dd>
            </div>
          ))}
        </dl>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" className={OUTLINE_BUTTON} disabled={isSaving}>
              Turn off this account
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Turn off Gift Card Redemptions?</AlertDialogTitle>
              <AlertDialogDescription>
                Nobody can use the account for new entries. The old entries stay in your books and do not change.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => onRetire(preview.preview_token)}>Turn off</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </Panel>
  );
}
