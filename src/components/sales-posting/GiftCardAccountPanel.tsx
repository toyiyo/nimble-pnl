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
    <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h2 className="text-[13px] font-semibold text-foreground">Old account: Gift Card Redemptions</h2>
      </div>
      <div className="p-4 space-y-4">
        <p className="text-[13px] text-muted-foreground">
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
            <Button variant="outline" className="h-9 px-4 rounded-lg text-[13px] font-medium" disabled={isSaving}>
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
    </section>
  );
}
