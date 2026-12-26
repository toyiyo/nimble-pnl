import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Calendar } from 'lucide-react';
import {
  stepPayrollPeriod,
  payrollPresetRange,
  type PayrollPeriod,
  type PayrollRangePreset,
} from '@/utils/payrollPeriodParams';
import { orderCustomRange } from '@/utils/payrollCustomRange';
import { endOfDay, format, startOfDay } from 'date-fns';
import { toDateOnlyString } from '@/lib/dateOnly';

interface PayPeriodPickerProps {
  /** The period from `parsePayrollPeriodParams`. */
  period: PayrollPeriod;
  /** Write the new period back to the URL with `payrollPeriodToParams`. */
  onChange: (period: PayrollPeriod) => void;
}

const PRESET_LABELS: Record<PayrollRangePreset, string> = {
  current_week: 'Current Week',
  last_week: 'Last Week',
  last_2_weeks: 'Last 2 Weeks',
  custom: 'Custom Range',
};

/** Read the `YYYY-MM-DD` value of a date input as local midnight. */
function parseInputDate(value: string): Date | null {
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
}

/**
 * The pay period picker of the Payroll and Commissions pages. The page keeps
 * the period in the URL (`?period=...&start=...&end=...`).
 */
export function PayPeriodPicker({ period, onChange }: PayPeriodPickerProps) {
  const id = useId();
  const startId = `${id}-start`;
  const endId = `${id}-end`;
  const presetId = `${id}-preset`;

  const handlePresetChange = (value: string) => {
    const preset = value as PayrollRangePreset;
    if (preset === 'custom') {
      // Keep the range on the screen as the first custom range.
      onChange({ ...period, preset });
    } else {
      onChange({ preset, ...payrollPresetRange(preset) });
    }
  };

  const handleDateChange = (edge: 'start' | 'end', value: string) => {
    const day = parseInputDate(value);
    if (!day) return;
    const start = edge === 'start' ? startOfDay(day) : period.start;
    const end = edge === 'end' ? endOfDay(day) : period.end;
    onChange({ preset: 'custom', ...orderCustomRange(start, end) });
  };

  return (
    <div className="flex items-center gap-4 flex-wrap">
      <div className="flex items-center gap-2">
        <Calendar className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <Label htmlFor={presetId} className="text-[14px] font-medium text-foreground">
          Pay Period:
        </Label>
      </div>
      <Select value={period.preset} onValueChange={handlePresetChange}>
        <SelectTrigger id={presetId} className="h-10 w-[200px] text-[14px] bg-muted/30 border-border/40 rounded-lg">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(PRESET_LABELS) as PayrollRangePreset[]).map((preset) => (
            <SelectItem key={preset} value={preset}>
              {PRESET_LABELS[preset]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {period.preset === 'custom' && (
        <div className="flex items-end gap-3 flex-wrap">
          <div className="flex flex-col gap-1">
            <Label htmlFor={startId} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
              Start date
            </Label>
            <Input
              id={startId}
              type="date"
              value={toDateOnlyString(period.start)}
              onChange={(e) => handleDateChange('start', e.target.value)}
              className="h-10 w-[170px] text-[14px] bg-muted/30 border-border/40 rounded-lg"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={endId} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
              End date
            </Label>
            <Input
              id={endId}
              type="date"
              value={toDateOnlyString(period.end)}
              onChange={(e) => handleDateChange('end', e.target.value)}
              className="h-10 w-[170px] text-[14px] bg-muted/30 border-border/40 rounded-lg"
            />
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button
          onClick={() => onChange(stepPayrollPeriod(period, -1))}
          variant="outline"
          size="sm"
          aria-label="Previous pay period"
        >
          ← Previous
        </Button>
        <Badge variant="outline" className="px-3 tabular-nums">
          {format(period.start, 'MMM d')} - {format(period.end, 'MMM d, yyyy')}
        </Badge>
        <Button
          onClick={() => onChange(stepPayrollPeriod(period, 1))}
          variant="outline"
          size="sm"
          aria-label="Next pay period"
        >
          Next →
        </Button>
      </div>
    </div>
  );
}
