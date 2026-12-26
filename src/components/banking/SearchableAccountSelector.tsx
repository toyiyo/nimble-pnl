import { useState, useMemo, useEffect } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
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
import { useChartOfAccounts, type ChartAccount } from "@/hooks/useChartOfAccounts";
import { useRestaurantContext } from "@/contexts/RestaurantContext";

interface SearchableAccountSelectorProps {
  value?: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  filterByTypes?: readonly string[];
  autoOpen?: boolean;
  triggerAriaLabel?: string;
  triggerClassName?: string;
  triggerId?: string;
}

export function SearchableAccountSelector({
  value,
  onValueChange,
  placeholder = "Select account",
  disabled = false,
  filterByTypes,
  autoOpen = false,
  triggerAriaLabel,
  triggerClassName,
  triggerId,
}: SearchableAccountSelectorProps) {
  const [open, setOpen] = useState(autoOpen);
  const { selectedRestaurant } = useRestaurantContext();
  const { accounts, loading } = useChartOfAccounts(selectedRestaurant?.restaurant_id || '');

  const selectedAccount = useMemo(
    () => accounts?.find((account) => account.id === value),
    [accounts, value]
  );

  // Filter accounts by type if specified (include sub-accounts of matching parents)
  const filteredAccounts = useMemo(() => {
    if (!accounts) return [];
    if (!filterByTypes || filterByTypes.length === 0) return accounts;
    
    // Include accounts that match the filter type OR whose parent matches the filter type
    return accounts.filter(acc => {
      // If account itself matches the filter, include it
      if (filterByTypes.includes(acc.account_type)) return true;
      
      // If it's a sub-account, check if parent matches filter
      if (acc.parent_account_id && acc.parent_account) {
        return filterByTypes.includes(acc.parent_account.account_type);
      }
      
      return false;
    });
  }, [accounts, filterByTypes]);

  // Organize accounts with parent-child relationships
  const organizedAccounts = useMemo(() => {
    if (!filteredAccounts) return {};
    
    // Separate parents and subs
    const parents = filteredAccounts.filter(acc => !acc.parent_account_id);
    const subsMap = filteredAccounts.reduce((map, acc) => {
      if (acc.parent_account_id) {
        if (!map[acc.parent_account_id]) map[acc.parent_account_id] = [];
        map[acc.parent_account_id].push(acc);
      }
      return map;
    }, {} as Record<string, typeof filteredAccounts>);
    
    // Group parents by type
    return parents.reduce((acc, account) => {
      const type = account.account_type;
      if (!acc[type]) acc[type] = [];
      acc[type].push({ 
        account, 
        subAccounts: subsMap[account.id] || [] 
      });
      return acc;
    }, {} as Record<string, Array<{ account: ChartAccount; subAccounts: ChartAccount[] }>>);
  }, [filteredAccounts]);

  const isEmpty = !loading && filteredAccounts.length === 0;
  const isDisabled = disabled || loading;

  // Automatically open the popover when requested (e.g., after clicking "Categorize")
  useEffect(() => {
    if (autoOpen) {
      setOpen(true);
    }
  }, [autoOpen]);

  const modal = useInsideScrollLock();

  return (
    <Popover open={open} onOpenChange={setOpen} modal={modal}>
      <PopoverTrigger asChild>
        <Button
          id={triggerId}
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-busy={loading}
          aria-label={triggerAriaLabel}
          className={cn("w-full justify-between", triggerClassName)}
          disabled={isDisabled}
        >
          {loading ? (
            <span className="flex items-center gap-2">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              Loading accounts...
            </span>
          ) : selectedAccount ? (
            <span className="flex items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">
                {selectedAccount.account_code}
              </span>
              {selectedAccount.account_name}
            </span>
          ) : (
            placeholder
          )}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[350px] p-0 bg-background z-50"
        align="start"
        collisionPadding={8}
        onWheel={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
      >
        <Command shouldFilter={true}>
          <CommandInput placeholder="Search accounts..." />
          <CommandList className="max-h-[300px] overflow-y-auto">
            {isEmpty ? (
              <div className="py-6 px-4 text-center text-sm text-muted-foreground">
                <p className="font-medium mb-1">No accounts found</p>
                <p className="text-xs">Create accounts in Chart of Accounts to get started</p>
              </div>
            ) : (
              <>
                <CommandEmpty>No account found.</CommandEmpty>
                {Object.entries(organizedAccounts).map(([type, items]) => (
                  <CommandGroup key={type} heading={type}>
                    {items.map(({ account, subAccounts }) => (
                      <div key={account.id}>
                        {/* Parent Account */}
                        <CommandItem
                          value={`${account.account_code} ${account.account_name}`}
                          onSelect={() => {
                            onValueChange(account.id);
                            setOpen(false);
                          }}
                        >
                          <Check
                            className={cn(
                              "mr-2 h-4 w-4",
                              value === account.id ? "opacity-100" : "opacity-0"
                            )}
                          />
                          <span className="flex items-center gap-2">
                            <span className="font-mono text-xs text-muted-foreground w-16">
                              {account.account_code}
                            </span>
                            <span>{account.account_name}</span>
                          </span>
                        </CommandItem>
                        
                        {/* Sub-Accounts */}
                        {subAccounts.map((subAccount) => (
                          <CommandItem
                            key={subAccount.id}
                            value={`${subAccount.account_code} ${subAccount.account_name} ${account.account_name}`}
                            onSelect={() => {
                              onValueChange(subAccount.id);
                              setOpen(false);
                            }}
                            className="ml-4"
                          >
                            <Check
                              className={cn(
                                "mr-2 h-4 w-4",
                                value === subAccount.id ? "opacity-100" : "opacity-0"
                              )}
                            />
                            <span className="text-muted-foreground mr-2">↳</span>
                            <span className="flex items-center gap-2">
                              <span className="font-mono text-xs text-muted-foreground w-16">
                                {subAccount.account_code}
                              </span>
                              <span className="text-sm">{subAccount.account_name}</span>
                            </span>
                          </CommandItem>
                        ))}
                      </div>
                    ))}
                  </CommandGroup>
                ))}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
