import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { toast } from 'sonner';

import { useSavePayrollDepartment } from '@/hooks/usePayrollLedger';

import { OTHER_DEPARTMENTS } from '@/lib/payrollImport/departments';
import { payrollErrorText } from '@/lib/payrollImport/labels';

import { INPUT_CLASS, PRIMARY_CLASS } from './styles';

interface DepartmentMapFormProps {
  restaurantId: string;
  labels: string[];
  departments: string[];
  canAddDepartment: boolean;
  onContinue: (map: Record<string, string>) => void;
}

/** A department name of the user cannot have this value. */
const ADD = '\u0000add';

/**
 * The file has labels that are not in the list. A label can be the name of a
 * person, so it leaves the browser only when the owner adds it to the list.
 */
export function DepartmentMapForm({ restaurantId, labels, departments, canAddDepartment, onContinue }: DepartmentMapFormProps) {
  const save = useSavePayrollDepartment(restaurantId);
  const [map, setMap] = useState<Record<string, string>>({});

  const handleChange = (label: string, value: string) => {
    if (value !== ADD) {
      setMap((current) => ({ ...current, [label]: value }));
      return;
    }
    save.mutate({ name: label, wages_account_id: null, is_private: false }, {
      onSuccess: () => toast.success('The department is in the list.'),
      onError: (cause) => toast.error(payrollErrorText(cause)),
    });
  };

  return (
    <section aria-labelledby="department-map" className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 id="department-map" className="text-[13px] font-semibold text-foreground">Choose the departments</h3>
        <p className="text-[13px] text-muted-foreground">
          These labels are not in your list. They stay in your browser until you add them. Do not add the name of a person.
        </p>
      </div>
      <div className="p-4 space-y-3">
        {labels.map((label, index) => (
          <div key={label} className="flex flex-wrap items-center justify-between gap-3">
            <Label htmlFor={`department-map-${index}`} className="text-[14px] text-foreground">{label}</Label>
            <Select value={map[label] ?? OTHER_DEPARTMENTS} onValueChange={(value) => handleChange(label, value)}>
              <SelectTrigger id={`department-map-${index}`} disabled={save.isPending} className={`${INPUT_CLASS} w-[220px]`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={OTHER_DEPARTMENTS}>{OTHER_DEPARTMENTS}</SelectItem>
                {departments.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
                {canAddDepartment && <SelectItem value={ADD}>Add this label to the list</SelectItem>}
              </SelectContent>
            </Select>
          </div>
        ))}
        <div className="flex justify-end">
          <Button onClick={() => onContinue(map)} disabled={save.isPending} className={PRIMARY_CLASS}>Show the entry</Button>
        </div>
      </div>
    </section>
  );
}
