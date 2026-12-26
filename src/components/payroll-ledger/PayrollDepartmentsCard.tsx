import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { SearchableAccountSelector } from '@/components/banking/SearchableAccountSelector';

import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import {
  useDeletePayrollDepartment,
  useSavePayrollDepartment,
  type PayrollDepartmentRow,
} from '@/hooks/usePayrollLedger';

import { payrollErrorText } from '@/lib/payrollImport/labels';

import { GHOST_CLASS, INPUT_CLASS, LABEL_CLASS, PRIMARY_CLASS } from './styles';

interface PayrollDepartmentsCardProps {
  restaurantId: string;
  departments: PayrollDepartmentRow[] | undefined;
  error: unknown;
  canEdit: boolean;
}

const COST_ACCOUNTS = ['expense', 'cogs'] as const;
const SUGGESTIONS = ['Front of House', 'Kitchen', 'Bar', 'Management'] as const;

export function PayrollDepartmentsCard({ restaurantId, departments, error, canEdit }: PayrollDepartmentsCardProps) {
  const save = useSavePayrollDepartment(restaurantId);
  const remove = useDeletePayrollDepartment(restaurantId);
  const [name, setName] = useState('');
  const isPending = save.isPending || remove.isPending;
  const listed = new Set(departments?.map((row) => row.name.toLowerCase()));
  const suggestions = SUGGESTIONS.filter((suggestion) => !listed.has(suggestion.toLowerCase()));

  const handleSave = (row: PayrollDepartmentRow, onSuccess?: () => void) =>
    save.mutate(row, { onSuccess, onError: (cause) => toast.error(payrollErrorText(cause)) });

  const handleAdd = (event: FormEvent) => {
    event.preventDefault();
    if (listed.has(name.trim().toLowerCase())) {
      toast.error('This department is already in the list.');
      return;
    }
    handleSave({ name: name.trim(), wages_account_id: null, is_private: false }, () => setName(''));
  };

  return (
    <section aria-labelledby="payroll-departments" className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h2 id="payroll-departments" className="text-[13px] font-semibold text-foreground">Departments</h2>
        <p className="text-[13px] text-muted-foreground">
          Choose the wages account of each department. A department that is private, or that has one employee, posts under
          "Other departments".
        </p>
      </div>
      <div className="p-4 space-y-4">
        {Boolean(error) && <p role="alert" className="text-[13px] text-destructive">{payrollErrorText(error)}</p>}
        {!departments && !error && <Skeleton className="h-16 w-full rounded-lg" />}
        {departments?.length === 0 && <p className="text-[13px] text-muted-foreground">The list has no department.</p>}
        <ul className="space-y-3">
          {departments?.map((row, index) => (
            <li key={row.name} className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[14px] font-medium text-foreground">{row.name}</span>
              <div className="flex flex-wrap items-center gap-3">
                <SearchableAccountSelector
                  value={row.wages_account_id ?? undefined}
                  onValueChange={(accountId) => handleSave({ ...row, wages_account_id: accountId })}
                  placeholder="Default wages account"
                  filterByTypes={COST_ACCOUNTS}
                  disabled={!canEdit || isPending}
                  triggerAriaLabel={`Wages account of ${row.name}`}
                  triggerClassName={`${INPUT_CLASS} w-[240px]`}
                />
                <div className="flex items-center gap-2">
                  <Switch
                    id={`department-private-${index}`}
                    checked={row.is_private}
                    disabled={!canEdit || isPending}
                    onCheckedChange={(isPrivate) => handleSave({ ...row, is_private: isPrivate })}
                    aria-label={`${row.name} is private`}
                    className="data-[state=checked]:bg-foreground"
                  />
                  <Label htmlFor={`department-private-${index}`} className="text-[13px] text-foreground">Private</Label>
                </div>
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={isPending}
                    onClick={() => remove.mutate({ name: row.name }, { onError: (cause) => toast.error(payrollErrorText(cause)) })}
                    aria-label={`Delete ${row.name} from the list`}
                    className="h-9 w-9 text-destructive hover:text-destructive/80"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {canEdit && departments && (
          <>
            <form onSubmit={handleAdd} className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-department" className={LABEL_CLASS}>New department</Label>
                <Input
                  id="new-department"
                  value={name}
                  maxLength={60}
                  onChange={(event) => setName(event.target.value)}
                  className={`${INPUT_CLASS} w-[240px]`}
                />
              </div>
              <Button type="submit" disabled={isPending || !name.trim()} className={PRIMARY_CLASS}>Add</Button>
            </form>
            {suggestions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[13px] text-muted-foreground">Add:</span>
                {suggestions.map((suggestion) => (
                  <Button
                    key={suggestion}
                    type="button"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleSave({ name: suggestion, wages_account_id: null, is_private: false })}
                    className={GHOST_CLASS}
                  >
                    {suggestion}
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
