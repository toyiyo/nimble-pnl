import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

import { useBankLedgerLinks } from '@/hooks/useBankLedgerLinks';
import { useAddUnconnectedBank } from '@/hooks/useStatementUploads';

import { formatBankName } from '@/lib/bankAccountName';

import { FIELD_CLASS, FIELD_LABEL_CLASS } from './BankDialogShell';

const NEW_BANK = 'new';

interface StatementAccountSelectProps {
  id: string;
  restaurantId: string;
  value: string;
  suggestedName?: string | null;
  onChange: (bankId: string) => void;
}

/** Choose the bank account of a statement, or add an account with no connection. */
export function StatementAccountSelect({ id, restaurantId, value, suggestedName, onChange }: StatementAccountSelectProps) {
  const { data: banks = [], isLoading, error } = useBankLedgerLinks(restaurantId);
  const [isNew, setIsNew] = useState(false);
  const [name, setName] = useState(suggestedName ?? '');
  // The shared row of the older PDF imports is not an account.
  const choices = banks.filter((bank) => bank.institution_name !== 'Manual Upload' && bank.bank_status !== 'disconnected');

  const addBank = useAddUnconnectedBank(restaurantId);
  const handleAdd = () =>
    addBank.mutate(name.trim(), {
      onSuccess: (bankId) => {
        setIsNew(false);
        onChange(bankId);
      },
    });

  if (isLoading) return <Skeleton className="h-16 w-full" />;
  if (error) {
    return <p className="text-[13px] text-destructive" role="alert">Your bank accounts did not load. Reload the page.</p>;
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id} className={FIELD_LABEL_CLASS}>Bank account</Label>
      <Select
        value={isNew ? NEW_BANK : value}
        onValueChange={(next) => {
          setIsNew(next === NEW_BANK);
          onChange(next === NEW_BANK ? '' : next);
        }}
      >
        <SelectTrigger id={id} className={FIELD_CLASS}><SelectValue placeholder="Choose an account" /></SelectTrigger>
        <SelectContent>
          {choices.map((bank) => (
            <SelectItem key={bank.connected_bank_id} value={bank.connected_bank_id}>
              {formatBankName(bank.institution_name, bank.account_mask)}
            </SelectItem>
          ))}
          <SelectItem value={NEW_BANK}>Add a new account</SelectItem>
        </SelectContent>
      </Select>
      {isNew && (
        <div className="flex gap-2">
          <Input
            aria-label="Name of the new account"
            className={FIELD_CLASS}
            value={name}
            maxLength={100}
            placeholder="Example: Checking 0001"
            onChange={(event) => setName(event.target.value)}
          />
          <Button variant="outline" className="h-10 rounded-lg text-[13px]" disabled={!name.trim() || addBank.isPending}
            onClick={handleAdd}>
            {addBank.isPending ? 'Adding...' : 'Add'}
          </Button>
        </div>
      )}
    </div>
  );
}
