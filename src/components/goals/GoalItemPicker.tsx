import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useInsideScrollLock } from '@/components/ui/scroll-lock-boundary';
import { Skeleton } from '@/components/ui/skeleton';

import { Check, ChevronsUpDown, X } from 'lucide-react';

import type { ItemOption, ItemOptionRow } from '@/lib/salesGoals';

import {
  filterItemOptions,
  formatNumber,
  goalPosLabel,
  mergeItemOptions,
} from '@/lib/salesGoals';
import { cn } from '@/lib/utils';

const NO_SALES_NOTE = 'No sales in 90 days';

interface GoalItemPickerProps {
  value: string[];
  onChange: (names: string[]) => void;
  rows: ItemOptionRow[] | undefined;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  /** The form label and the field error must reach the trigger button. */
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

function triggerText(count: number): string {
  if (count === 0) return 'Select items';
  return count === 1 ? '1 item selected' : `${count} items selected`;
}

interface PickerBodyProps {
  rows: ItemOptionRow[] | undefined;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  items: ItemOption[];
  hasMore: boolean;
  selected: Set<string>;
  onToggle: (name: string) => void;
}

function PickerBody({
  rows,
  isLoading,
  error,
  onRetry,
  items,
  hasMore,
  selected,
  onToggle,
}: PickerBodyProps) {
  if (isLoading) {
    return (
      <div className="p-2 space-y-2" data-testid="goal-item-picker-loading">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="py-6 px-4 text-center space-y-2">
        <p className="text-[13px] text-muted-foreground">Could not load items.</p>
        <Button
          type="button"
          variant="outline"
          onClick={onRetry}
          className="h-8 px-3 rounded-lg text-[13px] font-medium"
        >
          Retry
        </Button>
      </div>
    );
  }

  const noSales = !rows || rows.length === 0;
  return (
    <>
      {noSales && (
        <div className="py-6 px-4 text-center space-y-1">
          <p className="text-[13px] text-muted-foreground">No sales in the last 90 days</p>
          <Link
            to="/integrations"
            className="text-[13px] font-medium text-foreground underline underline-offset-2"
          >
            Connect a POS on the Integrations page
          </Link>
        </div>
      )}
      {!noSales && items.length === 0 && (
        <p className="py-6 text-center text-[13px] text-muted-foreground">No items match</p>
      )}
      {items.length > 0 && (
        <CommandGroup>
          {items.map((option) => {
            const isSelected = selected.has(option.name);
            return (
              <CommandItem
                key={option.name}
                // cmdk trims the value. The encoded name keeps "Latte" and "Latte " apart.
                value={encodeURIComponent(option.name)}
                onSelect={() => onToggle(option.name)}
                className="cursor-pointer gap-2"
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {isSelected && (
                    <Check className="h-4 w-4" aria-hidden="true" data-testid="goal-item-selected" />
                  )}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[14px] font-medium text-foreground">
                    {option.name}
                  </span>
                  <span className="text-[12px] text-muted-foreground">
                    {option.hasSales ? `${formatNumber(option.units)} units` : NO_SALES_NOTE}
                  </span>
                </div>
                {option.posSystems.map((pos) => (
                  <span
                    key={pos}
                    className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground"
                  >
                    {goalPosLabel(pos)}
                  </span>
                ))}
              </CommandItem>
            );
          })}
        </CommandGroup>
      )}
      {hasMore && (
        <p className="px-3 py-2 text-[12px] text-muted-foreground border-t border-border/40">
          Type to find more
        </p>
      )}
    </>
  );
}

/** Searchable multi-select of menu items for a sales goal (design 8.6). */
export function GoalItemPicker({
  value,
  onChange,
  rows,
  isLoading,
  error,
  onRetry,
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
}: GoalItemPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const modal = useInsideScrollLock();

  const options = useMemo(() => mergeItemOptions(rows ?? [], value), [rows, value]);
  const { items, hasMore } = useMemo(() => filterItemOptions(options, query), [options, query]);
  const selected = useMemo(() => new Set(value), [value]);
  const hasSalesByName = useMemo(
    () => new Map(options.map((option) => [option.name, option.hasSales])),
    [options],
  );

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery('');
  };

  const remove = (name: string) => {
    onChange(value.filter((item) => item !== name));
  };

  const toggle = (name: string) => {
    if (selected.has(name)) remove(name);
    else onChange([...value, name]);
  };

  return (
    <div className="space-y-2">
      <Popover open={open} onOpenChange={handleOpenChange} modal={modal}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            className="h-10 w-full justify-between text-[14px] bg-muted/30 border-border/40 rounded-lg font-normal"
          >
            <span className={cn('truncate', value.length === 0 && 'text-muted-foreground')}>
              {triggerText(value.length)}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[--radix-popover-trigger-width] min-w-[280px] p-0" align="start">
          {/* cmdk links the input to this label with aria-labelledby. */}
          <Command shouldFilter={false} label="Search items">
            <CommandInput placeholder="Search items..." value={query} onValueChange={setQuery} />
            <CommandList className="max-h-72 overflow-y-auto">
              <PickerBody
                rows={rows}
                isLoading={isLoading}
                error={error}
                onRetry={onRetry}
                items={items}
                hasMore={hasMore}
                selected={selected}
                onToggle={toggle}
              />
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {value.length > 0 && (
        <ul aria-label="Selected items" className="flex flex-wrap gap-1.5">
          {value.map((name) => (
            <li
              key={name}
              className="flex items-center gap-1 rounded-md border border-border/40 bg-muted/30 pl-2 pr-1 py-0.5"
            >
              <span className="text-[13px] text-foreground">{name}</span>
              {rows && hasSalesByName.get(name) === false && (
                <span className="text-[11px] text-muted-foreground">({NO_SALES_NOTE})</span>
              )}
              <button
                type="button"
                aria-label={`Remove ${name}`}
                onClick={() => remove(name)}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
