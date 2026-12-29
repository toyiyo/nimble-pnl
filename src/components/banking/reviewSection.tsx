import { Button } from '@/components/ui/button';

import type { LucideIcon } from 'lucide-react';

/** The rows that a section shows first, and adds each time. */
export const REVIEW_PAGE = 5;

export const REVIEW_SECTION_CLASS = 'rounded-xl border border-border/40 bg-muted/30 overflow-hidden';
export const ROW_CLASS =
  'flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-lg border border-border/40 bg-background';
export const SMALL_BUTTON_CLASS = 'h-8 px-3 rounded-lg text-[13px] font-medium';

export function SectionTitle({ icon: Icon, title, count }: Readonly<{ icon: LucideIcon; title: string; count: number }>) {
  return (
    <div className="px-4 py-3 border-b border-border/40 bg-muted/50 flex items-center gap-2">
      <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
      <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
      <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">{count}</span>
    </div>
  );
}

export function ShowMore({ total, shown, onClick }: Readonly<{ total: number; shown: number; onClick: () => void }>) {
  if (total <= shown) return null;
  return (
    <Button variant="ghost" className={SMALL_BUTTON_CLASS} onClick={onClick}>
      Show {Math.min(REVIEW_PAGE, total - shown)} more
    </Button>
  );
}
