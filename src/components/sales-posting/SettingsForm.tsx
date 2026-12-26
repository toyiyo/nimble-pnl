import { useState, type FormEvent } from 'react';

import { Panel } from '@/components/sales-posting/Panel';
import { SettingsFields } from '@/components/sales-posting/SettingsFields';
import { StartDateNotice } from '@/components/sales-posting/StartDateNotice';
import { HELP_TEXT, PRIMARY_BUTTON } from '@/components/sales-posting/styles';
import { Button } from '@/components/ui/button';
import { useStartDateCheck, type SalesPostingSettings } from '@/hooks/useSalesPosting';
import { isUsableStartDate, limitOf } from '@/lib/salesPostingSetup';

interface SettingsFormProps {
  restaurantId: string | null;
  settings: SalesPostingSettings;
  canEdit: boolean;
  isSaving: boolean;
  onSave: (settings: SalesPostingSettings) => void;
}

/** The start date and the limit after the start. SetupGuide has the form for the first start. */
export function SettingsForm({ restaurantId, settings, canEdit, isSaving, onSave }: Readonly<SettingsFormProps>) {
  const [startDate, setStartDate] = useState(settings.start_date);
  const [limit, setLimit] = useState(String(settings.difference_limit));
  const isNewDate = startDate !== settings.start_date;
  const check = useStartDateCheck(restaurantId, startDate, isNewDate);

  const limitValue = limitOf(limit);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isUsableStartDate(startDate) && limitValue !== null) {
      onSave({ start_date: startDate, difference_limit: limitValue });
    }
  };

  return (
    <Panel title="Start date and limit">
      <form onSubmit={submit} className="p-4 space-y-4">
        <p className={HELP_TEXT}>
          Each complete day of register sales gets one entry in your books. No day before the start date changes.
        </p>
        <SettingsFields startDate={startDate} limit={limit} canEdit={canEdit} onStartDate={setStartDate} onLimit={setLimit} />
        {isNewDate && <StartDateNotice check={check} suggestedDate={settings.start_date} canEdit={canEdit} onUseDate={setStartDate} />}
        {canEdit ? (
          <Button
            type="submit"
            disabled={!isUsableStartDate(startDate) || limitValue === null || isSaving || check.isLoading}
            className={PRIMARY_BUTTON}
          >
            Save
          </Button>
        ) : (
          <p className={HELP_TEXT}>The owner or the accountant sets these values.</p>
        )}
      </form>
    </Panel>
  );
}
