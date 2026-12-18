import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { AlertTriangle, CheckCircle2 } from 'lucide-react';

import { getMondayOfWeek } from '@/hooks/useShiftPlanner';
import {
  templatePlanErrorMessage,
  useApplyTemplatePlan,
  useWeekTemplatePlan,
  type ApplyWeekTemplatePlanResult,
} from '@/hooks/useWeekTemplatePlan';

import type { SchedulePlanTemplate, TemplateMergeMode, TemplateTimeOffMode } from '@/types/scheduling';

import { TemplateApplyFields } from '@/components/scheduling/TemplateApplyFields';
import { WeekTemplatePlanReview } from '@/components/scheduling/WeekTemplates/WeekTemplatePlanReview';
import { isPastWeek, planChangeCount } from '@/lib/schedulePlanTemplates';
import { formatLocalDate } from '@/lib/shiftInterval';

type WeekTemplateApplyView = 'pick' | 'planning' | 'plan_error' | 'review' | 'done';

const HEADINGS: Record<WeekTemplateApplyView, string> = {
  pick: 'Pick a week',
  planning: 'Planning the changes',
  plan_error: 'The plan did not load',
  review: 'Review the changes',
  done: 'Template applied',
};

const PRIMARY = 'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';
const GHOST = 'h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground';

function describeResult(r: ApplyWeekTemplatePlanResult): string {
  const parts = [
    `${r.inserted_count} added`,
    `${r.changed_count} changed`,
    `${r.deleted_count} deleted`,
  ];
  const trade = r.trade_count ? ` ${r.trade_count} posted for trade.` : '';
  return `${parts.join(', ')}.${trade}`;
}

interface WeekTemplateApplyFlowProps {
  restaurantId: string | null;
  /** Restaurant IANA time zone. */
  tz: string;
  /** The template to apply. Null until the user selects one. */
  template: SchedulePlanTemplate | null;
  /** Content above the week fields in the pick state (the Copy Week template list). */
  pickSlot?: ReactNode;
  onCancel: () => void;
  onViewWeek?: (monday: Date) => void;
  /** True while the apply runs. The dialog then blocks `Esc`. */
  onBusyChange?: (busy: boolean) => void;
  /** Radio group name. Must be unique on the page. */
  radioName?: string;
}

/**
 * The states pick, planning, plan error, review and done of a template apply.
 * Shared by the Week Templates dialog and the Copy Week template tab.
 */
export function WeekTemplateApplyFlow({
  restaurantId,
  tz,
  template,
  pickSlot,
  onCancel,
  onViewWeek,
  onBusyChange,
  radioName = 'weekTemplateMergeMode',
}: Readonly<WeekTemplateApplyFlowProps>) {
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  const [mode, setMode] = useState<TemplateMergeMode>('replace');
  const [timeOff, setTimeOff] = useState<TemplateTimeOffMode>('skip');
  const [stage, setStage] = useState<'pick' | 'review' | 'done'>('pick');
  const [applyError, setApplyError] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyWeekTemplatePlanResult | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // `isPending` updates only after a render. Two clicks in one task both see it false, so a ref blocks the second apply.
  const applyingRef = useRef(false);

  const targetMonday = useMemo(() => (selectedDate ? getMondayOfWeek(selectedDate) : null), [selectedDate]);
  const mondayISO = targetMonday ? formatLocalDate(targetMonday) : null;
  const past = isPastWeek(targetMonday);

  const planQuery = useWeekTemplatePlan({
    restaurantId,
    templateId: template?.id ?? null,
    mondayISO: stage === 'pick' ? null : mondayISO,
    mode,
    timeOff,
    tz,
  });
  const applyPlan = useApplyTemplatePlan(restaurantId);
  const busy = applyPlan.isPending;

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  let view: WeekTemplateApplyView = stage;
  if (stage === 'review') {
    if (planQuery.isError) view = 'plan_error';
    else if (!planQuery.data) view = 'planning';
  }

  useEffect(() => {
    if (view !== 'pick') headingRef.current?.focus();
  }, [view]);

  const plan = planQuery.data;
  const changeCount = plan ? planChangeCount(plan) : 0;
  const canReview = !!template && !!targetMonday && !past;
  const canApply = view === 'review' && !!plan && changeCount > 0 && !busy && !planQuery.isFetching;

  const handleApply = async () => {
    if (!plan || !template || !mondayISO || !canApply || applyingRef.current) return;
    applyingRef.current = true;
    setApplyError(null);
    try {
      const data = await applyPlan.mutateAsync({ templateId: template.id, mondayISO, plan });
      setResult(data);
      setStage('done');
    } catch (error) {
      // PT409 refetches the plan in the hook. The user confirms the new plan.
      setApplyError(templatePlanErrorMessage(error));
    } finally {
      applyingRef.current = false;
    }
  };

  const handleBack = () => {
    setApplyError(null);
    setStage('pick');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || view !== 'review') return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') return;
    e.preventDefault();
    void handleApply();
  };

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="px-6 py-5 space-y-4">
        {view === 'pick' ? (
          <>
            {pickSlot}
            {template && (
              <TemplateApplyFields
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                targetMonday={targetMonday}
                isPastWeek={past}
                mergeMode={mode}
                onMergeModeChange={setMode}
                timeOff={timeOff}
                onTimeOffChange={setTimeOff}
                radioName={radioName}
              />
            )}
          </>
        ) : (
          <h3 ref={headingRef} tabIndex={-1} className="text-[15px] font-semibold text-foreground outline-none">
            {HEADINGS[view]}
          </h3>
        )}

        {view === 'planning' && (
          <div className="space-y-3" aria-busy="true">
            <span className="sr-only">Planning the changes</span>
            <div className="grid grid-cols-2 gap-2">
              <Skeleton className="h-12 rounded-lg" />
              <Skeleton className="h-12 rounded-lg" />
            </div>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}

        {view === 'plan_error' && (
          <p role="alert" className="flex items-start gap-2 text-[13px] text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{templatePlanErrorMessage(planQuery.error)}</span>
          </p>
        )}

        {view === 'review' && plan && (
          <>
            {applyError && (
              <p role="alert" className="flex items-start gap-2 p-2.5 rounded-lg bg-destructive/10 border border-destructive/20 text-[13px] text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{applyError}</span>
              </p>
            )}
            <WeekTemplatePlanReview plan={plan} tz={tz} />
          </>
        )}

        {view === 'done' && result && (
          <output className="flex items-start gap-3 p-3 rounded-lg bg-muted/30 border border-border/40">
            <CheckCircle2 className="h-5 w-5 text-foreground shrink-0 mt-0.5" aria-hidden="true" />
            <span className="text-[13px] text-muted-foreground">{describeResult(result)}</span>
          </output>
        )}
      </div>

      <div className="sticky bottom-0 z-10 bg-background border-t border-border/40 px-6 py-4 flex justify-end gap-2">
        {view === 'pick' || view === 'done' ? (
          <Button type="button" variant="ghost" onClick={onCancel} className={GHOST}>
            {view === 'done' ? 'Close' : 'Cancel'}
          </Button>
        ) : (
          <Button type="button" variant="ghost" onClick={handleBack} disabled={busy} className={GHOST}>
            Back
          </Button>
        )}

        {view === 'pick' && (
          <Button type="button" onClick={() => setStage('review')} disabled={!canReview} className={PRIMARY}>
            Review changes
          </Button>
        )}
        {view === 'planning' && (
          <Button type="button" disabled className={PRIMARY}>
            Apply
          </Button>
        )}
        {view === 'plan_error' && (
          <Button type="button" onClick={() => void planQuery.refetch()} className={PRIMARY}>
            Try again
          </Button>
        )}
        {view === 'review' && (
          <Button type="button" onClick={() => void handleApply()} disabled={!canApply} className={PRIMARY}>
            {busy ? 'Applying…' : `Apply ${changeCount} ${changeCount === 1 ? 'change' : 'changes'}`}
          </Button>
        )}
        {view === 'done' && targetMonday && onViewWeek && (
          <Button type="button" onClick={() => onViewWeek(targetMonday)} className={PRIMARY}>
            View week
          </Button>
        )}
      </div>
    </div>
  );
}
