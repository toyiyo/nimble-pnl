import { useState } from 'react';

import { ChoiceField, TextField } from '@/components/assets/LedgerFormParts';
import { useBankLineSearch } from '@/hooks/useAssetLedger';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatDay } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { BankLine } from '@/hooks/useAssetLedger';

const MAX_LINES = 50;

interface BankLineFieldProps {
  id: string;
  label: string;
  restaurantId: string;
  direction: 'in' | 'out';
  value: BankLine | null;
  onChange: (line: BankLine | null) => void;
  /** The lines with this amount come first. */
  amount?: number;
  accountId?: string;
}

/** Search and select one bank line. */
export function BankLineField({ id, label, restaurantId, direction, value, onChange, amount, accountId }: Readonly<BankLineFieldProps>) {
  const [search, setSearch] = useState('');
  const { data = [], isLoading, error } = useBankLineSearch(restaurantId, {
    direction, search: useDebouncedValue(search, 300), amount, accountId,
  });
  // The selected line stays in the list, or the field shows an empty value.
  const lines = value && !data.some((line) => line.transaction_id === value.transaction_id) ? [value, ...data] : data;

  let hint = data.length < MAX_LINES ? `${data.length} lines` : `The first ${MAX_LINES} lines. Search to find more.`;
  if (isLoading) hint = 'The lines load now.';

  return (
    <div className="space-y-3">
      <TextField id={`${id}-search`} label={`Search: ${label.toLowerCase()}`} value={search} onChange={setSearch} placeholder="Name, amount or 2026-01-31" />
      <ChoiceField
        id={id} label={label} value={value?.transaction_id ?? ''} placeholder="Select a bank line" hint={hint}
        onChange={(lineId) => onChange(lines.find((line) => line.transaction_id === lineId) ?? null)}
        options={lines.map((line) => ({
          value: line.transaction_id,
          label: `${formatDay(line.line_date)} ${formatAssetCurrency(line.amount)} ${line.description}`,
        }))}
      />
      {error && <p role="alert" className="text-[13px] text-destructive">The bank lines did not load. {error.message}</p>}
    </div>
  );
}
