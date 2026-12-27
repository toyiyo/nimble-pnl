import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

import { OUTLINE_BUTTON } from '@/components/sales-posting/styles';
import { Button } from '@/components/ui/button';

import { CircleAlert, CircleCheck, CircleX, Info, Loader2, type LucideIcon } from 'lucide-react';

import type { PostingStatus } from '@/lib/salesPostingSetup';
import { cn } from '@/lib/utils';

const TONES: Record<PostingStatus['tone'], { icon: LucideIcon; box: string; color: string }> = {
  loading: { icon: Loader2, box: 'border-border/40 bg-muted/30', color: 'text-muted-foreground animate-spin' },
  error: { icon: CircleX, box: 'border-destructive/30 bg-destructive/5', color: 'text-destructive' },
  action: { icon: CircleAlert, box: 'border-warning/30 bg-warning/10', color: 'text-warning-strong' },
  info: { icon: Info, box: 'border-border/40 bg-muted/30', color: 'text-muted-foreground' },
  good: { icon: CircleCheck, box: 'border-success/30 bg-success/10', color: 'text-success-strong' },
};

interface PostingStatusLineProps {
  status: PostingStatus;
  /** After the first start: the button that had the focus is gone. */
  takesFocus?: boolean;
  onOpenDays: () => void;
  onOpenDeposits: () => void;
}

/** One line: all is good, or what needs the owner. */
export function PostingStatusLine({ status, takesFocus = false, onOpenDays, onOpenDeposits }: Readonly<PostingStatusLineProps>) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takesFocus) line.current?.focus();
  }, [takesFocus]);
  const { icon: Icon, box, color } = TONES[status.tone];
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4', box)}>
      <div className="flex items-center gap-2 min-w-0">
        <Icon className={cn('h-4 w-4 shrink-0', color)} aria-hidden="true" />
        <p ref={line} tabIndex={-1} role="status" className="outline-none text-[14px] font-medium text-foreground">{status.text}</p>
      </div>
      {(status.showDays || status.showDeposits || status.showDepositMatch) && (
        <div className="flex flex-wrap gap-2">
          {status.showDays && (
            <Button variant="outline" className={OUTLINE_BUTTON} onClick={onOpenDays}>Show the days</Button>
          )}
          {status.showDeposits && (
            <Button variant="outline" className={OUTLINE_BUTTON} onClick={onOpenDeposits}>Show the deposits</Button>
          )}
          {status.showDepositMatch && (
            <Button asChild variant="outline" className={OUTLINE_BUTTON}>
              <Link to="/banking/deposit-match">Open Deposit Match</Link>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
