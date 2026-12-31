import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { PAYROLL_PROVIDERS, type PayrollProvider, type ProviderChoice } from '@/lib/payrollImport/providers';

import { INPUT_CLASS, LABEL_CLASS } from './styles';

interface PayrollProviderFieldsProps {
  value: ProviderChoice | null;
  onChange: (choice: ProviderChoice) => void;
}

export function PayrollProviderFields({ value, onChange }: PayrollProviderFieldsProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="payroll-provider" className={LABEL_CLASS}>Payroll provider</Label>
        <Select
          value={value?.provider ?? ''}
          onValueChange={(provider) => onChange({ provider: provider as PayrollProvider })}
        >
          <SelectTrigger id="payroll-provider" className={INPUT_CLASS}>
            <SelectValue placeholder="Select your provider" />
          </SelectTrigger>
          <SelectContent>
            {PAYROLL_PROVIDERS.map(({ key, label }) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
            <SelectItem value="other">Other</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {value?.provider === 'other' && (
        <div className="space-y-1.5">
          <Label htmlFor="payroll-provider-name" className={LABEL_CLASS}>Name of the provider</Label>
          <Input
            id="payroll-provider-name"
            autoComplete="off"
            maxLength={60}
            aria-describedby="payroll-provider-name-help"
            value={value.provider_name ?? ''}
            onChange={(event) => onChange({ provider: 'other', provider_name: event.target.value })}
            className={INPUT_CLASS}
          />
          <p id="payroll-provider-name-help" className="text-[13px] text-muted-foreground">
            Type the name as your bank shows it. The app uses it to find the bank lines.
          </p>
        </div>
      )}
    </div>
  );
}
