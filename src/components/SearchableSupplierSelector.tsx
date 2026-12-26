import { useState, useMemo } from "react";
import { Check, ChevronsUpDown, Plus, X } from "lucide-react";
import Fuse from 'fuse.js';
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useInsideScrollLock } from "@/components/ui/scroll-lock-boundary";
import { Supplier } from '@/hooks/useSuppliers';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SearchableSupplierSelectorProps {
  value?: string;
  onValueChange: (value: string, isNew: boolean) => void;
  suppliers: Supplier[];
  disabled?: boolean;
  placeholder?: string;
  showNewIndicator?: boolean;
  /** Name to display when value is 'new_supplier' (e.g., from OCR) */
  pendingNewName?: string;
  /** Marks the trigger as invalid for assistive technology. */
  ariaInvalid?: boolean;
  /** The ID of the element that describes the trigger, for example an error message. */
  ariaDescribedBy?: string;
}

export function SearchableSupplierSelector({
  value,
  onValueChange,
  suppliers,
  disabled = false,
  placeholder = "Search suppliers...",
  showNewIndicator = false,
  pendingNewName = '',
  ariaInvalid,
  ariaDescribedBy,
}: SearchableSupplierSelectorProps) {
  const [open, setOpen] = useState(false);
  const [searchValue, setSearchValue] = useState("");
  
  // Fuzzy search implementation with Fuse.js
  const fuse = useMemo(() => {
    return new Fuse(suppliers, {
      keys: ['name'],
      threshold: 0.4,
      includeScore: true,
      ignoreLocation: true,
      minMatchCharLength: 2,
    });
  }, [suppliers]);
  
  // Show all suppliers if no search, otherwise use fuzzy search
  const filteredSuppliers = useMemo(() => {
    if (!searchValue) return suppliers;
    
    const results = fuse.search(searchValue);
    return results.map(result => result.item);
  }, [searchValue, fuse, suppliers]);

  const selectedSupplier = suppliers.find((supplier) => supplier.id === value);
  // A staged new name is a non-empty value, not the "new_supplier"
  // sentinel, with no matching supplier. Exclude UUIDs: a UUID value
  // means the supplier list has not loaded yet, not a real name.
  const isStagedNewName =
    !!value?.trim() && value !== 'new_supplier' && !selectedSupplier && !UUID_RE.test(value);

  // Handle display for special values
  const getDisplayValue = () => {
    if (value === 'new_supplier') {
      // Prefer pendingNewName (from OCR), then searchValue, then fallback
      return pendingNewName || searchValue || '+ Create New Supplier';
    }
    if (selectedSupplier) return selectedSupplier.name;
    if (isStagedNewName) return value;
    return placeholder;
  };

  const showNewStyling = value === 'new_supplier' || isStagedNewName;

  const handleSelect = (supplierId: string) => {
    if (supplierId === 'new_supplier') {
      onValueChange(searchValue, true);
      setOpen(false);
      return;
    }
    
    onValueChange(supplierId, false);
    setOpen(false);
    setSearchValue('');
  };

  const modal = useInsideScrollLock();

  return (
    <div className="relative w-full">
      <Popover open={open} onOpenChange={setOpen} modal={modal}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={ariaInvalid || undefined}
            aria-describedby={ariaDescribedBy}
            className="w-full justify-between"
            disabled={disabled}
          >
            <span className={cn(
              "truncate",
              showNewStyling && "text-primary font-medium"
            )}>
              {getDisplayValue()}
              {showNewIndicator && showNewStyling && (
                <span className="ml-2 text-xs text-muted-foreground"> (new)</span>
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
      <PopoverContent className="w-full sm:w-[400px] p-0 bg-background border shadow-md z-50" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={placeholder}
            value={searchValue}
            onValueChange={setSearchValue}
          />
          <CommandList 
            className="max-h-72 overflow-y-auto overscroll-contain"
            style={{ WebkitOverflowScrolling: 'touch' } as React.CSSProperties}
          >
            <CommandEmpty>
              <div className="py-6 text-center text-sm">
                <p className="text-muted-foreground">No suppliers found</p>
              </div>
            </CommandEmpty>
            
            {/* Special actions group */}
            {searchValue && (
              <CommandGroup heading="Actions">
                <CommandItem
                  value="new_supplier"
                  onSelect={() => handleSelect('new_supplier')}
                  className="cursor-pointer font-medium text-blue-600"
                >
                  <Check
                    className={cn(
                      "mr-2 h-4 w-4 flex-shrink-0",
                      value === 'new_supplier' ? "opacity-100" : "opacity-0"
                    )}
                  />
                  <span>+ Create New Supplier: "{searchValue}"</span>
                </CommandItem>
              </CommandGroup>
            )}
            
            {/* Existing suppliers group */}
            {filteredSuppliers.length > 0 && (
              <CommandGroup heading="Existing Suppliers">
                {filteredSuppliers.map((supplier) => (
                  <CommandItem
                    key={supplier.id}
                    value={supplier.id}
                    onSelect={() => handleSelect(supplier.id)}
                    className="cursor-pointer"
                  >
                    <Check
                      className={cn(
                        "mr-2 h-4 w-4 flex-shrink-0",
                        value === supplier.id ? "opacity-100" : "opacity-0"
                      )}
                    />
                    <div className="flex flex-col flex-1 min-w-0">
                      <span className="font-medium truncate">{supplier.name}</span>
                      {supplier.contact_email && (
                        <span className="text-xs text-muted-foreground truncate">
                          {supplier.contact_email}
                        </span>
                      )}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
    
    {/* Clear button - only show when a supplier is selected */}
    {value && value !== 'new_supplier' && !disabled && (
      <Button
        variant="ghost"
        size="icon"
        className="absolute right-8 top-1/2 -translate-y-1/2 h-6 w-6 hover:bg-destructive/10"
        onClick={(e) => {
          e.stopPropagation();
          onValueChange('', false);
          setSearchValue('');
        }}
        aria-label="Clear supplier"
      >
        <X className="h-3 w-3 text-muted-foreground hover:text-destructive" />
      </Button>
    )}
  </div>
  );
}
