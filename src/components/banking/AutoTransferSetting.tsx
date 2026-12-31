import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { useAutoTransferSetting, useSetAutoTransfer } from '@/hooks/useAutoTransferSetting';
import { usePermissions } from '@/hooks/usePermissions';

interface AutoTransferSettingProps {
  restaurantId: string;
  /** An owner or a manager. */
  canEdit: boolean;
}

/** The switch that stops the automatic transfers. Give it `key={restaurantId}`. */
export function AutoTransferSetting({ restaurantId, canEdit }: Readonly<AutoTransferSettingProps>) {
  const id = useId();
  const canRead = usePermissions().hasCapability('edit:transactions');
  const setting = useAutoTransferSetting(restaurantId, canRead);
  const save = useSetAutoTransfer();

  if (!canRead) return null;
  if (setting.isLoading) return <Skeleton className="h-[74px] w-full rounded-xl" />;
  // After a failed refresh, the old value can be false. Do not show it.
  if (setting.isError) {
    return (
      <div role="alert" className="flex items-center justify-between gap-3 p-4 rounded-xl border border-border/40">
        <p className="text-[13px] text-destructive">The setting for automatic transfers did not load.</p>
        <Button variant="outline" className="h-9 px-4 rounded-lg text-[13px] font-medium" onClick={() => void setting.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!setting.data?.is_released) return null;

  return (
    <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-border/40 bg-muted/30">
      <div className="min-w-0">
        <Label htmlFor={id} className="text-[14px] font-medium text-foreground">Record clear transfers automatically</Label>
        <p id={`${id}-help`} className="text-[13px] text-muted-foreground mt-0.5">
          The app records a transfer when two of your bank accounts have the same amount on the same day, only one match exists, and both
          bank texts name a transfer. Turn this off to record each transfer yourself. Earlier transfers stay.
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-help`}
        checked={setting.data.is_enabled}
        disabled={!canEdit || save.isPending}
        onCheckedChange={(isEnabled) => save.mutate({ restaurantId, isEnabled })}
        className="data-[state=checked]:bg-foreground"
      />
    </div>
  );
}
