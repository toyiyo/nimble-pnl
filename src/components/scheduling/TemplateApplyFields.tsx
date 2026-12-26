import { Calendar } from '@/components/ui/calendar';

import { AlertTriangle } from 'lucide-react';

import { getWeekEnd } from '@/hooks/useShiftPlanner';

import type { TemplateMergeMode, TemplateTimeOffMode } from '@/types/scheduling';

import { formatWeekRange } from '@/lib/schedulePlanTemplates';

interface TemplateApplyFieldsProps {
  selectedDate: Date | undefined;
  onSelectDate: (date: Date | undefined) => void;
  /** Monday of the selected week, or null. */
  targetMonday: Date | null;
  isPastWeek: boolean;
  mergeMode: TemplateMergeMode;
  onMergeModeChange: (mode: TemplateMergeMode) => void;
  timeOff: TemplateTimeOffMode;
  onTimeOffChange: (timeOff: TemplateTimeOffMode) => void;
  /** Radio group name. Must be unique on the page. */
  radioName?: string;
}

interface RadioOption<T extends string> {
  value: T;
  title: string;
  hint: string;
}

const MODES: RadioOption<TemplateMergeMode>[] = [
  { value: 'replace', title: 'Replace', hint: 'Make the week match the template. Locked shifts stay.' },
  { value: 'fill_gaps', title: 'Fill gaps', hint: 'Add a template shift only where no shift of the employee overlaps it.' },
];

const TIME_OFF_OPTIONS: RadioOption<TemplateTimeOffMode>[] = [
  { value: 'skip', title: 'Skip days with approved time off', hint: 'Skip template shifts on days with approved time off.' },
  { value: 'trade', title: 'Add the shift and post it for trade', hint: 'Another employee can take the shift.' },
];

function RadioFieldset<T extends string>({
  legend, name, options, value, onChange,
}: Readonly<{ legend: string; name: string; options: RadioOption<T>[]; value: T; onChange: (value: T) => void }>) {
  return (
    <fieldset>
      <legend className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider mb-2">{legend}</legend>
      <div className="space-y-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex items-center gap-3 p-3 rounded-lg border border-border/40 cursor-pointer hover:border-border transition-colors"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="accent-foreground"
            />
            {/* Spans, not <p>: a label holds phrasing content only. */}
            <span>
              <span className="block text-[14px] font-medium text-foreground">{option.title}</span>
              <span className="block text-[12px] text-muted-foreground">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Week picker, mode and time-off choice. Shared by Copy Week and Week Templates. */
export function TemplateApplyFields({
  selectedDate,
  onSelectDate,
  targetMonday,
  isPastWeek,
  mergeMode,
  onMergeModeChange,
  timeOff,
  onTimeOffChange,
  radioName = 'mergeMode',
}: Readonly<TemplateApplyFieldsProps>) {
  return (
    <div className="space-y-4">
      <div>
        <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider mb-3">Apply to week</p>
        <div className="flex justify-center">
          <Calendar
            mode="single"
            selected={selectedDate}
            onSelect={onSelectDate}
            className="rounded-lg border border-border/40"
          />
        </div>
      </div>

      {targetMonday && (
        <div className="flex items-center justify-between p-3 rounded-lg bg-muted/30 border border-border/40">
          <span className="text-[13px] text-muted-foreground">Target week</span>
          <span className="text-[13px] font-medium text-foreground">
            {formatWeekRange(targetMonday, getWeekEnd(targetMonday))}
          </span>
        </div>
      )}

      {isPastWeek && targetMonday && (
        <div className="flex items-center gap-2 p-2.5 rounded-lg bg-destructive/10 border border-destructive/20">
          <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
          <p className="text-[12px] text-destructive">Cannot apply to a past week.</p>
        </div>
      )}

      <RadioFieldset legend="Mode" name={radioName} options={MODES} value={mergeMode} onChange={onMergeModeChange} />
      <RadioFieldset
        legend="Time off"
        name={`${radioName}-timeOff`}
        options={TIME_OFF_OPTIONS}
        value={timeOff}
        onChange={onTimeOffChange}
      />
    </div>
  );
}
