import { useMemo, useState } from 'react';

import { ChoiceField, TextField } from '@/components/assets/LedgerFormParts';
import { formatAssetCurrency } from '@/types/assets';
import type { OpenBankLine } from '@/hooks/useAssetLedger';

const MAX_SHOWN = 50;

interface BankLineFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (id: string) => void;
  lines: readonly OpenBankLine[];
  isLoading?: boolean;
}

/** Select a bank line that has no category. The search covers all lines. The list shows the first 50. */
export function BankLineField({ id, label, value, onChange, lines, isLoading = false }: Readonly<BankLineFieldProps>) {
  const [search, setSearch] = useState('');
  const options = useMemo(
    () => lines.map((line) => ({
      value: line.id,
      label: `${line.transaction_date.slice(0, 10)} ${formatAssetCurrency(Math.abs(line.amount))} ${line.description}`,
    })),
    [lines],
  );
  const words = search.toLowerCase().replace(/[$,]/g, '').split(/\s+/).filter(Boolean);
  const found = options.filter((option) => {
    const text = option.label.toLowerCase().replace(/[$,]/g, '');
    return words.every((word) => text.includes(word));
  });
  // The selected line stays in the list, or the field shows an empty value.
  const shown = found.slice(0, MAX_SHOWN);
  const selected = options.find((option) => option.value === value);
  if (selected && !shown.includes(selected)) shown.unshift(selected);

  return (
    <div className="space-y-3">
      <TextField id={`${id}-search`} label={`Search: ${label.toLowerCase()}`} value={search} onChange={setSearch} placeholder="Name, date or amount" />
      <ChoiceField
        id={id} label={label} value={value} onChange={onChange} options={shown}
        placeholder={isLoading ? 'Loading' : 'Select a bank line with no category'}
        hint={found.length > MAX_SHOWN ? `${MAX_SHOWN} of ${found.length} lines. Search to find more.` : `${found.length} lines with no category.`}
      />
    </div>
  );
}
