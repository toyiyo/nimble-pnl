import * as ProgressPrimitive from '@radix-ui/react-progress';

import { cn } from '@/lib/utils';

interface GoalProgressProps {
  /** Percent of the goal. Values outside 0-100 are clamped. */
  value: number;
  /** Accessible name, normally the goal name. */
  label: string;
  /** Spoken value, for example "412 of 1,000 units". */
  valueText: string;
  className?: string;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)));
}

/**
 * Accessible progress bar for a goal (design 8.4). The shared progress.tsx
 * does not pass `value` to Radix, so it has no aria-valuenow. This wrapper does.
 */
export function GoalProgress({ value, label, valueText, className }: GoalProgressProps) {
  const percent = clampPercent(value);
  return (
    <ProgressPrimitive.Root
      value={percent}
      max={100}
      aria-label={label}
      getValueLabel={() => valueText}
      className={cn('relative h-2 w-full overflow-hidden rounded-full bg-muted', className)}
    >
      <ProgressPrimitive.Indicator
        className="h-full w-full bg-foreground transition-transform"
        style={{ transform: `translateX(-${100 - percent}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}
