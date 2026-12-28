import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';

import { ListChecks } from 'lucide-react';

import type { LedgerSegment } from '@/hooks/useLedgerSegments';
import { useSaveSetupState, useSegmentBankAccounts, useSetupState } from '@/hooks/useSegmentSetup';

import { firstStep, kindWords, MIN_NAMES, stepBeside, visibleSteps, type SetupStepId } from '@/lib/accounting/segmentSetup';

import { BankAccountsPanel } from './BankAccountsPanel';
import { CostsPanel } from './CostsPanel';
import { PanelState } from './PanelState';
import { PastEntriesPanel } from './PastEntriesPanel';
import { RegistersPanel } from './RegistersPanel';
import { INTRO_TITLE, SegmentIntro, WHO_SETS_UP } from './SegmentIntro';
import { SegmentListPanel } from './SegmentListPanel';

const PRIMARY = 'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';
const GHOST = 'h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground';

/** The question of each step. */
const STEP_TITLES: Record<SetupStepId, (one: string) => string> = {
  names: () => 'Which brands, locations or departments do you have?',
  registers: (one) => `Which ${one} uses each register?`,
  banks: (one) => `Is a bank account for one ${one} only?`,
  costs: (one) => `Which suppliers and fees belong to one ${one}?`,
  check: () => 'Is the result correct?',
};

interface GuideProps {
  restaurantId: string;
  segments: readonly LedgerSegment[];
  /** The step that a link asks for. null: the step where the owner stopped. */
  openAt: SetupStepId | null;
  onClose: () => void;
  onFinish: () => void;
}

interface FrameProps {
  title: string;
  description: string;
  progress?: number;
  children: React.ReactNode;
  footer: React.ReactNode;
}

/** The title takes the focus on each step, so a screen reader reads the new question. */
function Frame({ title, description, progress, children, footer }: FrameProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [title]);
  return (
    <>
      <DialogHeader className="space-y-3 border-b border-border/40 px-6 pt-6 pb-4 text-left">
        <div className="flex items-center gap-3 pr-6">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted/50">
            <ListChecks className="h-5 w-5 text-foreground" />
          </div>
          <div>
            <DialogTitle ref={titleRef} tabIndex={-1} className="text-[17px] font-semibold text-foreground focus:outline-none">{title}</DialogTitle>
            <DialogDescription className="mt-0.5 text-[13px] text-muted-foreground">{description}</DialogDescription>
          </div>
        </div>
        {progress !== undefined && <Progress value={progress} aria-label="Progress of the setup" className="h-1.5" />}
      </DialogHeader>
      <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 px-6 py-4">{footer}</div>
    </>
  );
}

function IntroFrame({ canEdit, onClose, onStart }: { canEdit: boolean; onClose: () => void; onStart: () => void }) {
  return (
    <Frame
      title={INTRO_TITLE}
      description="For a business with more than one part in the same books"
      footer={canEdit ? (
        <>
          <Button variant="ghost" onClick={onClose} className={GHOST}>Not now</Button>
          <Button onClick={onStart} className={PRIMARY}>Start the setup</Button>
        </>
      ) : (
        <>
          <p className="text-[13px] text-foreground">{WHO_SETS_UP}</p>
          <Button onClick={onClose} className={PRIMARY}>Close</Button>
        </>
      )}
    >
      <SegmentIntro />
    </Frame>
  );
}

/** Finds the first step one time. A later answer must not move the owner to a different step. */
function Guide(props: GuideProps) {
  const { restaurantId, segments, openAt, onClose } = props;
  const setup = useSetupState(restaurantId);
  const banks = useSegmentBankAccounts(restaurantId);

  if (setup.data === undefined || banks.isLoading) {
    return (
      <Frame title="Setup" description="The guide loads your last step" footer={<Button variant="ghost" onClick={onClose} className={GHOST}>Close</Button>}>
        <PanelState isLoading={setup.isLoading || banks.isLoading} error={setup.error} isEmpty={false} emptyText="" onRetry={() => setup.refetch()}>{null}</PanelState>
      </Frame>
    );
  }

  return (
    <Steps
      {...props}
      steps={visibleSteps(banks.data?.length)}
      startAt={openAt ?? firstStep(setup.data?.step ?? null, segments.length, countActive(segments))}
      wasFinished={!!setup.data?.finished_at}
    />
  );
}

const countActive = (segments: readonly LedgerSegment[]) => segments.filter((segment) => segment.is_active).length;

interface StepsProps extends GuideProps {
  steps: SetupStepId[];
  /** null: the first screen */
  startAt: SetupStepId | null;
  wasFinished: boolean;
}

/** One question for each step. Each answer saves at once, so the owner can stop at any time. */
function Steps({ restaurantId, segments, steps, startAt, wasFinished, onClose, onFinish }: StepsProps) {
  const save = useSaveSetupState(restaurantId);
  const [picked, setPicked] = useState(startAt);
  // The bank step can go away, for example after a bank account loses its last answer.
  const step = picked === 'banks' && !steps.includes('banks') ? 'costs' : picked;

  const go = (next: SetupStepId | null) => {
    setPicked(next);
    if (next) save.mutate({ step: next, isFinished: wasFinished });
  };

  if (step === null) return <IntroFrame canEdit onClose={onClose} onStart={() => go('names')} />;

  const words = kindWords(segments);
  const number = steps.indexOf(step) + 1;
  const next = stepBeside(steps, step, 1);
  const needsNames = step === 'names' && countActive(segments) < MIN_NAMES;
  const contents = {
    names: <SegmentListPanel restaurantId={restaurantId} segments={segments} />,
    registers: <RegistersPanel restaurantId={restaurantId} segments={segments} />,
    banks: <BankAccountsPanel restaurantId={restaurantId} segments={segments} />,
    costs: <CostsPanel restaurantId={restaurantId} segments={segments} />,
    check: <PastEntriesPanel restaurantId={restaurantId} segments={segments} />,
  };

  const finish = () => save.mutate({ step: 'check', isFinished: true }, { onSuccess: onFinish });

  return (
    <Frame
      title={STEP_TITLES[step](words.one)}
      description={`Step ${number} of ${steps.length}. Each answer saves at once. You can stop and continue later.`}
      progress={(number / steps.length) * 100}
      footer={(
        <>
          <Button variant="ghost" onClick={() => go(stepBeside(steps, step, -1))} className={GHOST}>Back</Button>
          <div className="flex flex-wrap items-center gap-3">
            {needsNames && <p id="setup-needs-names" className="text-[13px] text-muted-foreground">Add two names to continue.</p>}
            {next
              ? <Button onClick={() => go(next)} disabled={needsNames} aria-describedby={needsNames ? 'setup-needs-names' : undefined} className={PRIMARY}>Next</Button>
              : <Button onClick={finish} disabled={save.isPending} className={PRIMARY}>Finish and show the report</Button>}
          </div>
        </>
      )}
    >
      {contents[step]}
    </Frame>
  );
}

interface SegmentSetupDialogProps extends Omit<GuideProps, 'onClose'> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEdit: boolean;
  /** The control that gets the focus when the dialog closes. The control that opened it can be gone. */
  focusAfterClose: () => HTMLElement | null;
}

export function SegmentSetupDialog({ open, onOpenChange, canEdit, focusAfterClose, ...guide }: SegmentSetupDialogProps) {
  const close = () => onOpenChange(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-dvh max-h-dvh max-w-2xl flex-col gap-0 border-border/40 p-0 sm:h-[85vh] sm:max-h-[85vh]"
        // The title of the step takes the focus.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusAfterClose()?.focus();
        }}
      >
        {canEdit ? <Guide {...guide} onClose={close} /> : <IntroFrame canEdit={false} onClose={close} onStart={close} />}
      </DialogContent>
    </Dialog>
  );
}
