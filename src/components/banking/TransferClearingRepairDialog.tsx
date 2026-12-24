import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

import { FileSearch } from 'lucide-react';

import { useTransferClearingMutations, type ClearingRepairPreview } from '@/hooks/useTransferClearingRepair';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

import { BankDialogShell, GHOST_BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from './BankDialogShell';

const STATUS_TEXT: Record<ClearingRepairPreview['rows'][number]['status'], string> = {
  pair: 'Becomes a transfer',
  single: 'Has no partner. Use Record Transfer in its menu.',
  closed_month: 'The month is closed. It does not change.',
  review: 'Needs a manual check. It does not change.',
};

interface TransferClearingRepairDialogProps {
  restaurantId: string;
  preview: ClearingRepairPreview;
  isFetching: boolean;
  onClose: () => void;
}

/** Only the owner sees this. Nothing changes before the confirm. */
export function TransferClearingRepairDialog({ restaurantId, preview, isFetching, onClose }: TransferClearingRepairDialogProps) {
  const [confirmed, setConfirmed] = useState(false);
  const { apply, stop } = useTransferClearingMutations(restaurantId);
  const canStop = preview.pair_count + preview.single_count + preview.review_count === 0;
  const isPending = apply.isPending || stop.isPending;
  const total = preview.pair_count * 2 + preview.single_count + preview.closed_month_count + preview.review_count;

  const handleConfirm = () => {
    setConfirmed(false);
    if (canStop) stop.mutate(undefined, { onSuccess: onClose });
    else apply.mutate(preview.token);
  };

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={FileSearch}
      title="Old transfer accounts"
      description="This report changes nothing until you confirm."
      footer={
        <>
          <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Close</Button>
          {(canStop || preview.pair_count > 0) && (
            <Button className={PRIMARY_BUTTON_CLASS} disabled={!confirmed || isPending || isFetching} onClick={handleConfirm}>
              {isPending ? 'Working...' : canStop ? 'Stop these accounts' : `Record ${preview.pair_count} transfers`}
            </Button>
          )}
        </>
      }
    >
      <ul className="space-y-1">
        {preview.accounts.map((account) => (
          <li key={account.account_code} className="flex justify-between gap-3 text-[14px] text-foreground">
            <span>{account.account_code} {account.account_name}</span>
            <span>{formatCurrency(account.balance)}</span>
          </li>
        ))}
      </ul>
      {preview.pair_count > 0 && (
        <p className="text-[14px] font-medium text-foreground">
          {preview.pair_count} transfers, total {formatCurrency(preview.pair_total)}
        </p>
      )}
      {preview.rows.length > 0 && (
        <ul className="max-h-60 overflow-y-auto space-y-2">
          {preview.rows.map((row) => (
            <li key={row.journal_entry_id} className="text-[13px] text-muted-foreground">
              <span className="text-foreground">
                {formatDateOnly(row.entry_date)} {row.description} {formatCurrency(row.amount)}
              </span>
              <br />
              {row.bank_name ? `${row.bank_name} · ` : ''}{STATUS_TEXT[row.status]}
            </li>
          ))}
        </ul>
      )}
      {preview.rows.length < total && (
        <p className="text-[13px] text-muted-foreground">The first {preview.rows.length} of {total} transactions show here.</p>
      )}
      {(canStop || preview.pair_count > 0) && (
        <div className="flex items-start gap-2">
          <Checkbox id="confirm-clearing" checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} />
          <label htmlFor="confirm-clearing" className="text-[13px] text-foreground">
            {canStop
              ? 'I read this report. Stop the use of these accounts and of the rules that use them. The history stays.'
              : 'I read this report. Reverse these entries and record each pair as one transfer.'}
          </label>
        </div>
      )}
    </BankDialogShell>
  );
}
