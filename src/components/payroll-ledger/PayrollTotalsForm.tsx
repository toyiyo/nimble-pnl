import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

import { fromPayrollTotals, PAYROLL_TOTALS, type PayrollTotalField } from '@/lib/payrollImport/payrollTotals';
import { providerError, providerLabel, type ProviderChoice } from '@/lib/payrollImport/providers';
import type { NormalizedPayroll } from '@/lib/payrollImport/types';

import { INPUT_CLASS, LABEL_CLASS, PRIMARY_CLASS } from './styles';

interface PayrollTotalsFormProps {
  provider: ProviderChoice | null;
  isPending: boolean;
  onPayroll: (payroll: NormalizedPayroll) => void;
  onErrors: (errors: string[]) => void;
}

const DATES = [
  { key: 'start', label: 'Pay period start' },
  { key: 'end', label: 'Pay period end' },
  { key: 'check', label: 'Check date' },
] as const;

export function PayrollTotalsForm({ provider, isPending, onPayroll, onErrors }: PayrollTotalsFormProps) {
  const providerName = providerLabel(provider);
  const [dates, setDates] = useState({ start: '', end: '', check: '' });
  const [offCycle, setOffCycle] = useState(false);
  const [payrollId, setPayrollId] = useState('');
  const [totals, setTotals] = useState<Partial<Record<PayrollTotalField, string>>>({});

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!provider) {
      onErrors([providerError(provider) ?? '']);
      return;
    }
    const { payroll, errors } = fromPayrollTotals({
      ...provider,
      payroll_id: payrollId,
      off_cycle: offCycle,
      check_date: dates.check,
      pay_period: { start_date: dates.start, end_date: dates.end },
      totals,
    });
    onErrors(errors);
    if (payroll) onPayroll(payroll);
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        Copy the totals from the report of the processed payroll. Your provider calculates the taxes.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {DATES.map(({ key, label }) => (
          <div key={key} className="space-y-1.5">
            <Label htmlFor={`payroll-${key}`} className={LABEL_CLASS}>{label}</Label>
            <Input
              id={`payroll-${key}`}
              type="date"
              value={dates[key]}
              onChange={(event) => setDates((current) => ({ ...current, [key]: event.target.value }))}
              className={INPUT_CLASS}
            />
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Switch
          id="payroll-off-cycle"
          checked={offCycle}
          onCheckedChange={setOffCycle}
          className="data-[state=checked]:bg-foreground"
        />
        <Label htmlFor="payroll-off-cycle" className="text-[14px] text-foreground">Off-cycle payroll</Label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {PAYROLL_TOTALS.map(({ field, label, required }) => (
          <div key={field} className="space-y-1.5">
            <Label htmlFor={`payroll-${field}`} className="text-[13px] text-foreground">
              {label}
              {!required && <span className="text-muted-foreground"> (optional)</span>}
            </Label>
            <Input
              id={`payroll-${field}`}
              inputMode="decimal"
              autoComplete="off"
              value={totals[field] ?? ''}
              onChange={(event) => setTotals((current) => ({ ...current, [field]: event.target.value }))}
              className={INPUT_CLASS}
            />
          </div>
        ))}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="payroll-id" className="text-[13px] text-foreground">
          {providerName ? `${providerName} payroll id` : 'Payroll id'}<span className="text-muted-foreground"> (optional)</span>
        </Label>
        <Input
          id="payroll-id"
          autoComplete="off"
          aria-describedby="payroll-id-help"
          value={payrollId}
          onChange={(event) => setPayrollId(event.target.value)}
          className={INPUT_CLASS}
        />
        <p id="payroll-id-help" className="text-[13px] text-muted-foreground">
          The id or the run number in the report. It separates two off-cycle payrolls with the same dates.
        </p>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={isPending} className={PRIMARY_CLASS}>Show the entry</Button>
      </div>
    </form>
  );
}
