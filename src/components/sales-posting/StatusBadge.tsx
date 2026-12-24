import { needsAPerson, SALES_DAY_STATUS_LABELS, type SalesDayStatus } from '@/lib/salesPostingUi';
import { cn } from '@/lib/utils';

export function StatusBadge({ status }: Readonly<{ status: SalesDayStatus }>) {
  return (
    <span
      className={cn(
        'text-[11px] px-1.5 py-0.5 rounded-md whitespace-nowrap',
        needsAPerson(status) ? 'bg-warning/10 text-foreground' : 'bg-muted text-muted-foreground',
        status === 'error' && 'bg-destructive/10 text-destructive',
      )}
    >
      {SALES_DAY_STATUS_LABELS[status]}
    </span>
  );
}
