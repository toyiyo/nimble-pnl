import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Bell } from 'lucide-react';
import { IosInstallSteps } from '@/components/IosInstallSteps';
import { useWebPushSubscription } from '@/hooks/useWebPushSubscription';
import { isIosDevice, needsIosInstall } from '@/lib/installState';

const SWITCH_ID = 'shift-alerts-switch';
const STATUS_ID = 'shift-alerts-status';

/** The on/off control for shift alerts on this phone. */
export function ShiftAlertsSetting() {
  const { isSupported, isChecking, isSubscribed, otherRestaurant, permission, isLoading, error, subscribe, unsubscribe } =
    useWebPushSubscription();

  const needsInstall = !isSupported && needsIosInstall();
  const blocked = isSupported && permission === 'denied';
  const canSwitch = isSupported && !blocked;

  let status: ReactNode;
  if (needsInstall) {
    status = 'To get alerts on this phone, add EasyShiftHQ to your Home Screen:';
  } else if (!isSupported) {
    status = isIosDevice()
      ? 'Alerts need iOS 16.4 or later. Update your phone, then open this page again.'
      : 'This browser does not support alerts. Open EasyShiftHQ in Chrome.';
  } else if (blocked) {
    status = 'Alerts are blocked. Open your phone settings, allow notifications for EasyShiftHQ, then come back.';
  } else if (isSubscribed) {
    status = 'This phone gets an alert when your shifts change.';
  } else if (otherRestaurant) {
    status = 'This phone gets alerts for another restaurant. Turn this on to get alerts for this restaurant instead.';
  } else {
    status = 'Turn this on to get an alert when your shifts change.';
  }

  return (
    <div className="p-4 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Bell className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          {canSwitch ? (
            <Label htmlFor={SWITCH_ID} className="text-[14px] font-medium text-foreground">
              Shift alerts
            </Label>
          ) : (
            <span className="text-[14px] font-medium text-foreground">Shift alerts</span>
          )}
        </div>
        {canSwitch &&
          (isChecking ? (
            <Skeleton className="h-6 w-11 rounded-full" data-testid="shift-alerts-loading" />
          ) : (
            <Switch
              id={SWITCH_ID}
              className="data-[state=checked]:bg-foreground"
              checked={isSubscribed}
              disabled={isLoading}
              aria-describedby={STATUS_ID}
              onCheckedChange={(on) => void (on ? subscribe() : unsubscribe())}
            />
          ))}
      </div>
      <div className="pl-8 space-y-2">
        <p id={STATUS_ID} className="text-[13px] text-muted-foreground">
          {status}
        </p>
        {needsInstall && <IosInstallSteps />}
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
