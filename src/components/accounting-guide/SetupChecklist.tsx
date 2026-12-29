import { useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

import { Circle, CircleCheck, Clock, Lock, UserRound } from 'lucide-react';

import { guideProgress, type GuideStep, type StepState } from '@/lib/accounting/setupSteps';
import { SUBSCRIPTION_FEATURES, SUBSCRIPTION_PLANS } from '@/lib/subscriptionPlans';

import { GHOST, HELP_TEXT, PRIMARY, SECTION_TITLE } from './styles';

const STATES: Record<StepState, { Icon: typeof Circle; label: string; iconClass: string; badgeClass: string }> = {
  done: { Icon: CircleCheck, label: 'Done', iconClass: 'text-success-strong', badgeClass: 'bg-success/10 text-success-strong' },
  open: { Icon: Circle, label: 'Not done', iconClass: 'text-muted-foreground', badgeClass: 'bg-warning/10 text-foreground' },
  locked: { Icon: Lock, label: 'Not in your plan', iconClass: 'text-muted-foreground', badgeClass: 'bg-muted text-foreground' },
  other_role: { Icon: UserRound, label: 'Not done', iconClass: 'text-muted-foreground', badgeClass: 'bg-warning/10 text-foreground' },
};

/** The first open step that the store needs has the main button, so the user sees where to go. */
function StepAction({ step, isNext }: Readonly<{ step: GuideStep; isNext: boolean }>) {
  if (step.state === 'done') {
    return <Button asChild variant="ghost" className={GHOST}><Link to={step.page} aria-label={`Open: ${step.title}`}>Open</Link></Button>;
  }
  if (step.state === 'locked') {
    return <Button asChild variant="outline" className="h-9 rounded-lg text-[13px]"><Link to="/settings?tab=subscription" aria-label={`See the plans for: ${step.title}`}>See the plans</Link></Button>;
  }
  if (step.state === 'other_role') {
    return <Button asChild variant="ghost" className={GHOST}><Link to={step.page} aria-label={`Look at: ${step.title}`}>Look at it</Link></Button>;
  }
  return (
    <Button asChild variant={isNext ? 'default' : 'outline'} className={isNext ? PRIMARY : 'h-9 rounded-lg text-[13px]'}>
      <Link to={step.path}>{step.button}</Link>
    </Button>
  );
}

function StepRow({ step, number, isNext }: Readonly<{ step: GuideStep; number: number; isNext: boolean }>) {
  const { Icon, label, iconClass, badgeClass } = STATES[step.state];
  const isDone = step.state === 'done';
  return (
    <li
      data-testid={`step-${step.id}`}
      className={`flex flex-col gap-3 rounded-xl border bg-background p-4 sm:flex-row sm:items-center ${isNext ? 'border-foreground/40' : 'border-border/40'}`}
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconClass}`} aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-medium text-foreground">{number}. {step.title}</h3>
            <span className={`rounded-md px-1.5 py-0.5 text-[11px] ${badgeClass}`}>{label}</span>
            {step.skipText !== null && <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-foreground">Optional</span>}
          </div>
          {!isDone && (
            <>
              <p className={HELP_TEXT}>{step.what}</p>
              <p className={HELP_TEXT}><span className="font-medium text-foreground">Why: </span>{step.why}</p>
              <p className={`${HELP_TEXT} flex items-center gap-1.5`}>
                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="sr-only">Time: </span>{step.time}
              </p>
              {step.skipText && <p className={HELP_TEXT}>{step.skipText}</p>}
              {step.state === 'other_role' && <p className="text-[13px] text-foreground">{step.whoDoes}</p>}
              {step.state === 'locked' && step.feature && (
                <p className="text-[13px] text-foreground">
                  This step needs the {SUBSCRIPTION_PLANS[SUBSCRIPTION_FEATURES[step.feature].requiredTier].name} plan.
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <div className="pl-8 sm:pl-0"><StepAction step={step} isNext={isNext} /></div>
    </li>
  );
}

export function SetupChecklist({ steps }: Readonly<{ steps: readonly GuideStep[] }>) {
  const progress = guideProgress(steps);
  const [showAll, setShowAll] = useState(false);
  const isShort = progress.isComplete && !showAll;
  const next = steps.find((step) => step.state === 'open' && step.skipText === null);
  const isAllDone = progress.done === progress.total;

  return (
    <section aria-labelledby="setup-title" className="space-y-3">
      <div className="space-y-2">
        <h2 id="setup-title" className={SECTION_TITLE}>Set up your books</h2>
        <p className={HELP_TEXT}>
          {progress.isComplete && isAllDone && 'Your books are set up. The app checks this from your data.'}
          {progress.isComplete && !isAllDone && 'You did your steps. A different person does the open ones.'}
          {!progress.isComplete && 'Do the steps in this order. You can stop and continue later. The app marks a step as done from your data.'}
        </p>
        <div className="flex items-center gap-3">
          <Progress value={progress.total === 0 ? 0 : (progress.done / progress.total) * 100} aria-label="Progress of the setup" className="h-1.5 max-w-xs" />
          <span className="text-[13px] text-foreground">{progress.done} of {progress.total} needed steps done</span>
        </div>
      </div>
      {!isShort && (
        <ol className="space-y-2">
          {steps.map((step, index) => <StepRow key={step.id} step={step} number={index + 1} isNext={step === next} />)}
        </ol>
      )}
      {progress.isComplete && (
        <Button variant="ghost" aria-expanded={showAll} onClick={() => setShowAll(!showAll)} className={GHOST}>
          {showAll ? 'Hide the steps' : 'Show all steps, also the optional ones'}
        </Button>
      )}
    </section>
  );
}
