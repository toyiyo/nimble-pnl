import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { SalesPostingSettings } from '@/hooks/useSalesPosting';

const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const INPUT_CLASS =
  'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';

interface SettingsFormProps {
  settings: SalesPostingSettings | null;
  defaultStartDate: string;
  canEdit: boolean;
  isSaving: boolean;
  onSave: (settings: SalesPostingSettings) => void;
}

export function SettingsForm({ settings, defaultStartDate, canEdit, isSaving, onSave }: Readonly<SettingsFormProps>) {
  const [startDate, setStartDate] = useState(settings?.start_date ?? defaultStartDate);
  const [limit, setLimit] = useState(String(settings?.difference_limit ?? 5));

  const limitValue = Number(limit);
  const isValid = startDate !== '' && limit.trim() !== '' && Number.isFinite(limitValue) && limitValue >= 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isValid) onSave({ start_date: startDate, difference_limit: limitValue });
  };

  return (
    <form onSubmit={submit} className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h2 className="text-[13px] font-semibold text-foreground">Start date and limit</h2>
      </div>
      <div className="p-4 space-y-4">
        <p className="text-[13px] text-muted-foreground">
          Each complete day of register sales gets one entry in your books. No day before the start date changes. Pick
          the first day of a month that is still open.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="sales-start-date" className={LABEL_CLASS}>Start date</Label>
            <Input
              id="sales-start-date"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              disabled={!canEdit}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sales-difference-limit" className={LABEL_CLASS}>Largest difference to post ($)</Label>
            <Input
              id="sales-difference-limit"
              type="number"
              min="0"
              step="0.01"
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
              disabled={!canEdit}
              aria-describedby="sales-difference-help"
              className={INPUT_CLASS}
            />
            <p id="sales-difference-help" className="text-[13px] text-muted-foreground">
              A day with a larger difference waits for you.
            </p>
          </div>
        </div>
        {canEdit ? (
          <Button
            type="submit"
            disabled={!isValid || isSaving}
            className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
          >
            {settings ? 'Save' : 'Start sales posting'}
          </Button>
        ) : (
          <p className="text-[13px] text-muted-foreground">The owner or the accountant sets these values.</p>
        )}
      </div>
    </form>
  );
}
