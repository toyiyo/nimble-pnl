import { SALES_DAY_STATUS_LABELS, type SalesDayStatus } from '@/lib/salesPostingUi';
import { cn } from '@/lib/utils';

export function StatusBadge({ status }: Readonly<{ status: SalesDayStatus }>) {
  return (
    <span
      className={cn(
        'text-[11px] px-1.5 py-0.5 rounded-md whitespace-nowrap',
        status === 'posted' || status === 'empty' ? 'bg-muted text-muted-foreground' : 'bg-warning/10 text-foreground',
        status === 'error' && 'bg-destructive/10 text-destructive',
      )}
    >
      {SALES_DAY_STATUS_LABELS[status]}
    </span>
  );
}
