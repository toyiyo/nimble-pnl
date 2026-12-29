import type { Ref } from 'react';

import { FIELD, HELP_TEXT } from '@/components/sales-posting/styles';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const INPUT_CLASS = cn(FIELD, 'focus-visible:ring-1 focus-visible:ring-border');

interface SettingsFieldsProps {
  startDate: string;
  limit: string;
  canEdit: boolean;
  onStartDate: (date: string) => void;
  onLimit: (limit: string) => void;
  dateRef?: Ref<HTMLInputElement>;
}

export function SettingsFields({ startDate, limit, canEdit, onStartDate, onLimit, dateRef }: Readonly<SettingsFieldsProps>) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="sales-start-date" className={LABEL_CLASS}>Start date</Label>
        <Input
          ref={dateRef}
          id="sales-start-date"
          type="date"
          value={startDate}
          onChange={(event) => onStartDate(event.target.value)}
          disabled={!canEdit}
          aria-describedby="sales-start-date-help"
          className={INPUT_CLASS}
        />
        <p id="sales-start-date-help" className={HELP_TEXT}>
          Use the first day of a month that is still open. After a day posts, you cannot move the start date to a later
          day.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sales-difference-limit" className={LABEL_CLASS}>Largest difference to post ($)</Label>
        <Input
          id="sales-difference-limit"
          type="number"
          min="0"
          step="0.01"
          value={limit}
          onChange={(event) => onLimit(event.target.value)}
          disabled={!canEdit}
          aria-describedby="sales-difference-help"
          className={INPUT_CLASS}
        />
        <p id="sales-difference-help" className={HELP_TEXT}>
          The payments and the sales of a day can differ. A day with a larger difference waits for you.
        </p>
      </div>
    </div>
  );
}
