import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import type { LedgerSegment } from '@/hooks/useLedgerSegments';

import { sharedLabel } from '@/lib/accounting/segmentSetup';

const NONE = 'none';
const SHARED = 'shared';

interface SegmentSelectProps {
  segments: readonly LedgerSegment[];
  /** undefined: nothing is set. null: Shared. */
  value: string | null | undefined;
  onChange: (value: string | null | undefined) => void;
  ariaLabel: string;
  /** The text for "nothing is set". Without it, the list does not offer this choice. */
  noneLabel?: string;
  /** false: the list does not offer Shared, because "nothing is set" is Shared. */
  allowShared?: boolean;
  disabled?: boolean;
  id?: string;
}

export function SegmentSelect({
  segments, value, onChange, ariaLabel, noneLabel, allowShared = true, disabled, id,
}: SegmentSelectProps) {
  // An inactive brand stays in the list only where it is the current value.
  const options = segments.filter((segment) => segment.is_active || segment.id === value);
  let current = value ?? SHARED;
  // With no text for "nothing is set", the list shows "Choose".
  if (value === undefined || (value === null && !allowShared)) current = noneLabel ? NONE : '';

  const handleChange = (next: string) => {
    if (next === NONE) onChange(undefined);
    else if (next === SHARED) onChange(null);
    else onChange(next);
  };

  return (
    <Select value={current} onValueChange={handleChange} disabled={disabled}>
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className="h-9 w-full sm:w-52 shrink-0 text-[13px] bg-muted/30 border-border/40 rounded-lg"
      >
        <SelectValue placeholder="Choose" />
      </SelectTrigger>
      <SelectContent>
        {noneLabel && <SelectItem value={NONE}>{noneLabel}</SelectItem>}
        {allowShared && <SelectItem value={SHARED}>{sharedLabel(segments)}</SelectItem>}
        {options.map((segment) => (
          <SelectItem key={segment.id} value={segment.id}>{segment.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
