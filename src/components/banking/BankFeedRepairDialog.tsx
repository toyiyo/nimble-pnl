import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

import { FileSearch } from 'lucide-react';

import { useBankFeedRepair, type BankFeedRepairPreview } from '@/hooks/useBankFeed';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

import { BankDialogShell, GHOST_BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from './BankDialogShell';

type RepairRow = BankFeedRepairPreview['rows'][number];

const GROUPS: Record<RepairRow['result'], { title: string; text: string }> = {
  swap: {
    title: 'Swap to the good copy',
    text: 'The bank canceled the copy in your books. The good copy takes its place. Your totals do not change.',
  },
  amount: { title: 'Get a new amount', text: 'The bank changed the amount. Your books get the new amount.' },
  review: { title: 'Needs your decision', text: 'Nothing changes now. You decide each one in the list "Changes from the bank".' },
  facts: { title: 'Status only', text: 'We save the values of the bank. Your books do not change.' },
};

const resultText = (row: RepairRow) =>
  row.copy_date ? `${GROUPS[row.result].title}: ${formatDateOnly(row.copy_date)} ${row.copy_description}` : GROUPS[row.result].title;

interface BankFeedRepairDialogProps {
  restaurantId: string;
  preview: BankFeedRepairPreview;
  isFetching: boolean;
  onClose: () => void;
}

/** Only the owner sees this. Nothing changes before the confirm. */
export function BankFeedRepairDialog({ restaurantId, preview, isFetching, onClose }: Readonly<BankFeedRepairDialogProps>) {
  // The confirm is for one preview. A new token needs a new confirm.
  const [confirmedToken, setConfirmedToken] = useState<string | null>(null);
  const confirmed = confirmedToken === preview.token;
  const repair = useBankFeedRepair(restaurantId);
  const counts = [
    ['swap', preview.swap_count],
    ['amount', preview.amount_count],
    ['review', preview.review_count],
    ['facts', preview.status_count],
  ] as const;

  const countText = `${preview.total} ${preview.total === 1 ? 'transaction' : 'transactions'}`;

  const handleConfirm = () => {
    setConfirmedToken(null);
    repair.mutate(preview.token);
  };

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={FileSearch}
      title="Older transactions that differ from the bank"
      description="This report changes nothing until you confirm."
      footer={
        <>
          <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Close</Button>
          {preview.total > 0 && (
            <Button className={PRIMARY_BUTTON_CLASS} disabled={!confirmed || repair.isPending || isFetching} onClick={handleConfirm}>
              {repair.isPending ? 'Working...' : `Continue with ${countText}`}
            </Button>
          )}
        </>
      }
    >
      {repair.data && (
        <output className="block text-[14px] font-medium text-foreground">
          {repair.data.changed} changed. {repair.data.sentToReview} need your decision.
        </output>
      )}
      {preview.total === 0 ? (
        <p className="text-[14px] text-foreground">No older transaction differs from the bank now.</p>
      ) : (
        <>
          <ul className="space-y-3" aria-label="Groups of this report">
            {counts.filter(([, count]) => count > 0).map(([result, count]) => (
              <li key={result}>
                <p className="text-[14px] font-medium text-foreground">{GROUPS[result].title}: {count}</p>
                <p className="text-[13px] text-muted-foreground">{GROUPS[result].text}</p>
              </li>
            ))}
          </ul>
          <ul className="max-h-60 overflow-y-auto space-y-2" aria-label="Transactions of this report">
            {preview.rows.map((row) => (
              <li key={row.bank_transaction_id} className="text-[13px] text-muted-foreground">
                <span className="text-foreground">
                  {formatDateOnly(row.entry_date)} {row.description} {formatCurrency(row.amount)}
                  {row.new_amount !== row.amount && ` → ${formatCurrency(row.new_amount)}`}
                </span>
                <br />
                {row.bank_name} · {resultText(row)}
              </li>
            ))}
          </ul>
          {preview.rows.length < preview.total && (
            <p className="text-[13px] text-muted-foreground">The first {preview.rows.length} of {preview.total} transactions show here.</p>
          )}
          <div className="flex items-start gap-2">
            <Checkbox id="confirm-bank-feed" checked={confirmed} onCheckedChange={(value) => setConfirmedToken(value === true ? preview.token : null)} />
            <label htmlFor="confirm-bank-feed" className="text-[13px] text-foreground">
              I read this report. Do these steps now.
            </label>
          </div>
        </>
      )}
    </BankDialogShell>
  );
}
