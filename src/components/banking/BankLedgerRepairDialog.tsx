import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';

import { FileSearch } from 'lucide-react';

import { useApplyBankLedgerRepair, useBankLedgerRepairPreview } from '@/hooks/useBankLedgerLinks';

import { formatBankName } from '@/lib/bankAccountName';
import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

import { BankDialogShell, GHOST_BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from './BankDialogShell';

interface BankLedgerRepairDialogProps {
  restaurantId: string;
  isOwner: boolean;
  onClose: () => void;
}

/** The report shows first. Only the owner can confirm the change. */
export function BankLedgerRepairDialog({ restaurantId, isOwner, onClose }: BankLedgerRepairDialogProps) {
  const [confirmed, setConfirmed] = useState(false);
  const { data: preview, isLoading, isFetching, error } = useBankLedgerRepairPreview(restaurantId, true);
  const apply = useApplyBankLedgerRepair(restaurantId);
  const canMove = isOwner && !!preview && preview.move_count > 0;

  const handleApply = () => {
    if (!preview) return;
    setConfirmed(false);
    apply.mutate(preview.token);
  };

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={FileSearch}
      title="Past transactions on the wrong account"
      description="This report changes nothing."
      footer={
        <>
          <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Close</Button>
          {canMove && (
            <Button className={PRIMARY_BUTTON_CLASS} disabled={!confirmed || isFetching || apply.isPending} onClick={handleApply}>
              {apply.isPending ? 'Moving...' : `Move ${preview.move_count} transactions`}
            </Button>
          )}
        </>
      }
    >
      {isLoading && <Skeleton className="h-24 w-full" />}
      {error && <p className="text-[13px] text-destructive" role="alert">The report did not load. Close and try again.</p>}
      {preview && (
        <>
          {preview.move_count === 0 && (
            <p className="text-[14px] text-foreground">All transactions in open months are on the correct account.</p>
          )}
          {preview.moves.length > 0 && (
            <ul className="space-y-2">
              {preview.moves.map((move) => (
                <li key={`${move.bank_id}|${move.from_name}`} className="p-3 rounded-lg border border-border/40">
                  <p className="text-[14px] font-medium text-foreground">{formatBankName(move.bank_name, move.account_mask)}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {move.line_count} transactions, net {formatCurrency(move.amount)}. From {move.from_name} to {move.to_name}.
                  </p>
                </li>
              ))}
            </ul>
          )}
          {preview.not_moved.length > 0 && (
            <div className="space-y-2">
              <p className="text-[13px] font-semibold text-foreground">
                {preview.closed_month_count + preview.review_count} transactions stay where they are
                {preview.not_moved.length < preview.closed_month_count + preview.review_count &&
                  `. The first ${preview.not_moved.length} show here.`}
              </p>
              <ul className="max-h-40 overflow-y-auto space-y-1">
                {preview.not_moved.map((row) => (
                  <li key={`${row.journal_entry_id}|${row.amount}`} className="text-[13px] text-muted-foreground">
                    {formatDateOnly(row.entry_date)} {row.description} {formatCurrency(row.amount)} ·{' '}
                    {row.status === 'closed_month' ? 'The month is closed' : 'The entry needs a manual check'}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {canMove && (
            <div className="flex items-start gap-2">
              <Checkbox id="confirm-repair" checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} />
              <label htmlFor="confirm-repair" className="text-[13px] text-foreground">
                I read this report. Reverse these entries and post them on the linked accounts.
              </label>
            </div>
          )}
          {!isOwner && preview.move_count > 0 && (
            <p className="text-[13px] text-muted-foreground">Only the owner can move these transactions.</p>
          )}
        </>
      )}
    </BankDialogShell>
  );
}
