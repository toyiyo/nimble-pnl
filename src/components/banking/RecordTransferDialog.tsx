import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { ArrowLeftRight } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useBankLedgerLinks } from '@/hooks/useBankLedgerLinks';
import { useBankTransferMutations } from '@/hooks/useBankTransfers';

import { formatBankName } from '@/lib/bankAccountName';
import { formatCurrency } from '@/utils/pdfExport';

import {
  BankDialogShell,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  GHOST_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
} from './BankDialogShell';

interface RecordTransferDialogProps {
  transaction: { id: string; description: string; amount: number; connected_bank_id: string };
  onClose: () => void;
}

/** Record a transfer or a card payment from one bank line. */
export function RecordTransferDialog({ transaction, onClose }: RecordTransferDialogProps) {
  const [otherBankId, setOtherBankId] = useState('');
  const [otherSideId, setOtherSideId] = useState<string | null>(null);
  const { selectedRestaurant } = useRestaurantContext();
  const { data: banks = [], isLoading, error } = useBankLedgerLinks(selectedRestaurant?.restaurant_id);
  const { accept, createOneSided } = useBankTransferMutations();

  const isOut = transaction.amount < 0;
  const choices = banks.filter(
    (bank) => bank.connected_bank_id !== transaction.connected_bank_id && bank.bank_status !== 'disconnected',
  );
  const isPending = accept.isPending || createOneSided.isPending;

  const handleRecord = (ignoreOtherSide: boolean) =>
    createOneSided.mutate(
      { transactionId: transaction.id, otherBankId, ignoreOtherSide },
      {
        onSuccess: (result) => {
          if (result.action === 'other_side_exists') setOtherSideId(result.other_side_id);
          else onClose();
        },
      },
    );

  const handlePair = () => {
    if (otherSideId) accept.mutate({ firstId: transaction.id, secondId: otherSideId }, { onSuccess: onClose });
  };

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={ArrowLeftRight}
      title="Record a transfer"
      description={`${transaction.description} · ${formatCurrency(Math.abs(transaction.amount))}`}
      footer={
        otherSideId ? (
          <>
            <Button variant="ghost" className={GHOST_BUTTON_CLASS} disabled={isPending} onClick={() => handleRecord(true)}>
              It is a different transaction
            </Button>
            <Button className={PRIMARY_BUTTON_CLASS} disabled={isPending} onClick={handlePair}>
              Use both as one transfer
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Cancel</Button>
            <Button className={PRIMARY_BUTTON_CLASS} disabled={!otherBankId || isPending} onClick={() => handleRecord(false)}>
              {isPending ? 'Recording...' : 'Record transfer'}
            </Button>
          </>
        )
      }
    >
      {otherSideId ? (
        <p className="text-[14px] text-foreground" role="status">
          The other account already has a transaction with the opposite amount. Use the two transactions as one transfer?
        </p>
      ) : (
        <>
          <p className="text-[13px] text-muted-foreground">
            A transfer or a card payment moves money between your accounts. It is not income or an expense.
            When the other transaction arrives, it joins this transfer and does not count again.
          </p>
          <div className="space-y-2">
            <Label htmlFor="transfer-other-bank" className={FIELD_LABEL_CLASS}>
              {isOut ? 'The money went to' : 'The money came from'}
            </Label>
            <Select value={otherBankId} onValueChange={setOtherBankId} disabled={isLoading || choices.length === 0}>
              <SelectTrigger id="transfer-other-bank" className={FIELD_CLASS}>
                <SelectValue placeholder={isLoading ? 'Loading accounts...' : 'Choose an account'} />
              </SelectTrigger>
              <SelectContent>
                {choices.map((bank) => (
                  <SelectItem key={bank.connected_bank_id} value={bank.connected_bank_id}>
                    {formatBankName(bank.institution_name, bank.account_mask)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {error && <p className="text-[13px] text-destructive" role="alert">The accounts did not load. Close and try again.</p>}
            {!isLoading && !error && choices.length === 0 && (
              <p className="text-[13px] text-muted-foreground">Connect or import the other account first.</p>
            )}
          </div>
        </>
      )}
    </BankDialogShell>
  );
}
