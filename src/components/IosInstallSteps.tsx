import { Share } from 'lucide-react';

/** The steps that turn on shift alerts on an iPhone or iPad. */
export function IosInstallSteps() {
  return (
    <ol className="list-decimal pl-4 space-y-1 text-[13px] text-muted-foreground">
      <li>
        Tap Share <Share className="inline h-3.5 w-3.5 align-text-bottom" aria-hidden="true" /> in your browser.
      </li>
      <li>Tap &quot;Add to Home Screen&quot;.</li>
      <li>Open EasyShiftHQ from your Home Screen, sign in, and turn on shift alerts.</li>
    </ol>
  );
}
