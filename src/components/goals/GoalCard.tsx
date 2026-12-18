import { useRef } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { Archive, Check, MoreHorizontal, Pencil, X } from 'lucide-react';

import { GoalProgress } from '@/components/goals/GoalProgress';

import type { SalesGoalPeriodProgress, SalesGoalProgress } from '@/lib/salesGoals';

import {
  formatGoalHeadline,
  formatNumber,
  formatSecondaryLine,
  formatShare,
  goalPosLabel,
  paceStatus,
  periodLabel,
} from '@/lib/salesGoals';
import { cn } from '@/lib/utils';

const HISTORY_LIMIT = 5;

interface GoalCardProps {
  goal: SalesGoalProgress;
  canManage: boolean;
  /** The trigger element lets the page send focus back to it (design 8.5, 8.7). */
  onEdit: (goal: SalesGoalProgress, trigger: HTMLButtonElement | null) => void;
  onArchive: (goal: SalesGoalProgress, trigger: HTMLButtonElement | null) => void;
}

/** Percent of the goal for one period. GoalProgress clamps it. */
function goalPercent(goal: SalesGoalProgress, period: SalesGoalPeriodProgress): number {
  if (goal.target_value <= 0) return 0;
  const actual = goal.target_type === 'percent' ? (period.share_pct ?? 0) : period.units;
  return (actual / goal.target_value) * 100;
}

/** "412 of 1,000" or "8.0% of 15%". */
function actualOfTarget(goal: SalesGoalProgress, period: SalesGoalPeriodProgress): string {
  if (goal.target_type === 'percent') {
    return `${formatShare(period.share_pct)} of ${formatNumber(goal.target_value)}%`;
  }
  return `${formatNumber(period.units)} of ${formatNumber(goal.target_value)}`;
}

/** "412 of 1,000 units" or "8.0% of 15% of units". */
function progressValueText(goal: SalesGoalProgress, period: SalesGoalPeriodProgress): string {
  const unitSuffix = goal.target_type === 'percent' ? 'of units' : 'units';
  return `${actualOfTarget(goal, period)} ${unitSuffix}`;
}

/** "November 2026: 980 of 1,000, missed". */
function historyText(goal: SalesGoalProgress, period: SalesGoalPeriodProgress): string {
  const label = periodLabel(goal.period, period.start, period.end);
  const result = period.met ? 'met' : 'missed';
  return `${label}: ${actualOfTarget(goal, period)}, ${result}`;
}

const badgeClass = 'text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground';

/** One goal: progress, numbers, pace, and history (design 8.4). */
export function GoalCard({ goal, canManage, onEdit, onArchive }: GoalCardProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = goal.periods[0];
  const history = goal.periods.slice(1, 1 + HISTORY_LIMIT);
  const pace = paceStatus(goal);
  const paceIsBad = pace?.kind === 'behind' || pace?.kind === 'below_target';

  return (
    <div className="flex flex-col gap-4 p-4 rounded-xl border border-border/40 bg-background">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <h2 className="text-[14px] font-medium text-foreground truncate">{goal.name}</h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={badgeClass}>{goalPosLabel(goal.pos_system)}</span>
            <span className={badgeClass}>{goal.period === 'week' ? 'Weekly' : 'Monthly'}</span>
          </div>
        </div>
        {canManage && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={triggerRef}
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
                aria-label={`Actions for ${goal.name}`}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onEdit(goal, triggerRef.current)}>
                <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => onArchive(goal, triggerRef.current)}
              >
                <Archive className="mr-2 h-4 w-4" aria-hidden="true" />
                Archive
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {current && (
        <div className="space-y-2">
          <p className="text-[17px] font-semibold text-foreground">
            {formatGoalHeadline(goal, current)}
          </p>
          <GoalProgress
            value={goalPercent(goal, current)}
            label={goal.name}
            valueText={progressValueText(goal, current)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-muted-foreground">{formatSecondaryLine(goal, current)}</p>
            {pace && (
              <p
                className={cn(
                  'text-[13px] font-medium',
                  paceIsBad ? 'text-destructive' : 'text-foreground',
                )}
              >
                {pace.text}
              </p>
            )}
          </div>
        </div>
      )}

      {history.length > 0 && (
        <ul aria-label="Earlier periods" className="flex items-end gap-2">
          {history.map((period) => {
            const height = Math.min(100, Math.max(0, goalPercent(goal, period)));
            const Icon = period.met ? Check : X;
            return (
              <li key={period.start} className="flex flex-1 flex-col items-center gap-1">
                <span className="sr-only">{historyText(goal, period)}</span>
                <div
                  aria-hidden="true"
                  className="relative h-10 w-full overflow-hidden rounded-md bg-muted"
                >
                  <div
                    className={cn(
                      'absolute bottom-0 left-0 right-0',
                      period.met ? 'bg-foreground' : 'bg-muted-foreground/40',
                    )}
                    style={{ height: `${height}%` }}
                  />
                </div>
                <Icon
                  aria-hidden="true"
                  className={cn(
                    'h-3.5 w-3.5',
                    period.met ? 'text-foreground' : 'text-muted-foreground',
                  )}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
