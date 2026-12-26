import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useInsideScrollLock } from '@/components/ui/scroll-lock-boundary';

import { Check, ChevronsUpDown } from 'lucide-react';

import type { EmployeeOption } from '@/lib/commissions/loginMatch';

import { cn } from '@/lib/utils';

/** The value of the "No employee" option. */
const NO_EMPLOYEE = '__none__';

interface EmployeeComboboxProps {
  id?: string;
  options: readonly EmployeeOption[];
  value: string | null;
  onChange: (employeeId: string | null) => void;
  disabled?: boolean;
  /** The accessible name, for example "Employee for ANA". */
  ariaLabel: string;
}

/** A searchable employee field (D9 step 2 and the People tab). */
export function EmployeeCombobox({ id, options, value, onChange, disabled, ariaLabel }: Readonly<EmployeeComboboxProps>) {
  const [open, setOpen] = useState(false);
  const modal = useInsideScrollLock();
  const selected = options.find((o) => o.id === value) ?? null;

  const handleSelect = (employeeId: string | null) => {
    onChange(employeeId);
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
          aria-label={`${ariaLabel}: ${selected ? selected.label : 'none'}`}
          disabled={disabled}
          className={cn(
            'h-10 w-full justify-between text-[14px] font-normal bg-muted/30 border-border/40 rounded-lg',
            selected ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          <span className="truncate">{selected ? selected.label : 'Pick employee'}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search employees…" aria-label="Search employees" />
          <CommandList>
            <CommandEmpty>No employees match.</CommandEmpty>
            <CommandGroup>
              <CommandItem value={NO_EMPLOYEE} keywords={['no employee']} onSelect={() => handleSelect(null)}>
                <Check className={cn('mr-2 h-4 w-4', value === null ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
                <span className="text-[14px] text-muted-foreground">No employee</span>
              </CommandItem>
              {options.map((option) => (
                <CommandItem
                  key={option.id}
                  value={option.id}
                  keywords={[option.label]}
                  onSelect={() => handleSelect(option.id)}
                >
                  <Check
                    className={cn('mr-2 h-4 w-4', value === option.id ? 'opacity-100' : 'opacity-0')}
                    aria-hidden="true"
                  />
                  <span className="text-[14px] text-foreground">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
