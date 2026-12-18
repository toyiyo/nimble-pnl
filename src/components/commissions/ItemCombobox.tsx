import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useInsideScrollLock } from '@/components/ui/scroll-lock-boundary';

import { ChevronsUpDown } from 'lucide-react';

import { useCommissionItemCandidates } from '@/hooks/useCommissions';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';

import type { CommissionItemCandidate } from '@/hooks/useCommissions';

import { commissionItemKey } from '@/lib/commissions/ruleValidation';

interface ItemComboboxProps {
  restaurantId: string | undefined;
  /** The first business date of the search window (D5 `p_since`). */
  since: string;
  canEdit: boolean;
  /** The item keys that already have a row. The list hides them. */
  pickedKeys: ReadonlySet<string>;
  onPick: (candidate: CommissionItemCandidate) => void;
  id?: string;
}

/**
 * The "Add an item" combobox (D9 step 1, and the rule dialog later).
 * It searches D5 and shows at most 50 sold item names with the sold count.
 */
export function ItemCombobox({
  restaurantId,
  since,
  canEdit,
  pickedKeys,
  onPick,
  id,
}: Readonly<ItemComboboxProps>) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search, 250);
  const modal = useInsideScrollLock();
  const { data, isLoading, error } = useCommissionItemCandidates(restaurantId, since, term, canEdit && open);

  const sold = data ?? [];
  const candidates = sold.filter((c) => !pickedKeys.has(commissionItemKey(c.item_name)));
  const noSearch = term.trim() === '';

  let emptyText = 'No sold items match.';
  if (isLoading) emptyText = 'Loading items…';
  else if (error) emptyText = 'The items could not load. Close and try again.';
  else if (noSearch && sold.length > 0) emptyText = 'All sold items are in the list.';
  else if (noSearch) emptyText = 'No items sold in the last 30 days.';

  const handleSelect = (candidate: CommissionItemCandidate) => {
    onPick(candidate);
    setSearch('');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen} modal={modal}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          className="h-10 w-full justify-between text-[14px] font-normal text-muted-foreground bg-muted/30 border-border/40 rounded-lg"
        >
          Add an item…
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search sold items…" value={search} onValueChange={setSearch} maxLength={200} aria-label="Search sold items" />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            {candidates.length > 0 && (
              <CommandGroup heading="Sold in the last 30 days">
                {candidates.map((candidate) => (
                  <CommandItem
                    key={commissionItemKey(candidate.item_name)}
                    value={candidate.item_name}
                    onSelect={() => handleSelect(candidate)}
                    className="flex items-center justify-between gap-3"
                  >
                    <span className="text-[14px] text-foreground">{candidate.item_name}</span>
                    <span className="text-[13px] tabular-nums text-muted-foreground">{candidate.quantity} sold</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
