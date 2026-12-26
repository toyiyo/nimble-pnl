import { memo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

import { Checkbox } from '@/components/ui/checkbox';

import type { ReconciliationLine } from '@/hooks/useBankReconciliations';

import { cn, formatCurrency } from '@/lib/utils';
import { formatDateOnly } from '@/lib/dateOnly';

interface RowProps {
  line: ReconciliationLine;
  disabled: boolean;
  onToggle?: (lineId: string, cleared: boolean) => void;
}

const LineRow = memo(function LineRow({ line, disabled, onToggle }: Readonly<RowProps>) {
  const checked = line.state === 'cleared';
  const label = `${line.description ?? 'Line'}, ${formatDateOnly(line.entry_date)}, ${formatCurrency(line.amount)}`;
  return (
    <div className={cn('flex items-center gap-3 px-4 py-3 border-b border-border/40', checked && onToggle && 'bg-muted/30')}>
      {onToggle && (
        <Checkbox
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => onToggle(line.line_id, value === true)}
          aria-label={label}
        />
      )}
      <div className="flex-1 min-w-0">
        <p className="text-[14px] font-medium text-foreground truncate">{line.description}</p>
        <p className="text-[13px] text-muted-foreground flex items-center gap-2">
          {formatDateOnly(line.entry_date)}
          {line.reference_type === 'reconciliation_adjustment' && (
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-amber-500/10 text-foreground">Automatic adjustment</span>
          )}
        </p>
      </div>
      <span className="text-[14px] font-medium text-foreground tabular-nums">{formatCurrency(line.amount)}</span>
    </div>
  );
});

interface ReconciliationLineListProps {
  lines: ReconciliationLine[];
  label: string;
  disabled?: boolean;
  /** Without this the list is read-only. */
  onToggle?: (lineId: string, cleared: boolean) => void;
  className?: string;
}

export function ReconciliationLineList({ lines, label, disabled = false, onToggle, className }: Readonly<ReconciliationLineListProps>) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64,
    overscan: 10,
  });

  return (
    <div
      ref={parentRef}
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn('overflow-y-auto rounded-xl border border-border/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border', className)}
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={lines[row.index].line_id}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute left-0 top-0 w-full"
            style={{ transform: `translateY(${row.start}px)` }}
          >
            <LineRow line={lines[row.index]} disabled={disabled} onToggle={onToggle} />
          </div>
        ))}
      </div>
    </div>
  );
}
