import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { CategoriesSection } from '@/components/sales-posting/CategoriesSection';
import { HowItWorks } from '@/components/sales-posting/HowItWorks';
import { LoadState } from '@/components/sales-posting/LoadState';
import { MainAccountsSection } from '@/components/sales-posting/MainAccountsSection';
import { PaymentNamesSection } from '@/components/sales-posting/PaymentNamesSection';
import { SettingsFields } from '@/components/sales-posting/SettingsFields';
import { SourcesPanel } from '@/components/sales-posting/SourcesPanel';
import { StartDateNotice } from '@/components/sales-posting/StartDateNotice';
import { StartDialog } from '@/components/sales-posting/StartDialog';
import { HELP_TEXT, PRIMARY_BUTTON } from '@/components/sales-posting/styles';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';

import { Circle, CircleCheck } from 'lucide-react';

import {
  useHasDepositMatchRule,
  usePosTenderNames,
  useSalesDepositCount,
  useSalesPostingAccounts,
  useSalesPostingActions,
  useSalesPostingSources,
  useStartDateCheck,
} from '@/hooks/useSalesPosting';
import {
  countOf,
  firstCheckedDay,
  isUsableStartDate,
  limitOf,
  monthStart,
  nextMonthStart,
  setupSteps,
  showDate,
  suggestStartDate,
  unfinishedChoices,
  withChoices,
  type SetupStep,
  type SetupStepId,
} from '@/lib/salesPostingSetup';

/** In dollars. The database has the same default. */
const DEFAULT_DIFFERENCE_LIMIT = '5';

export const WHO_STARTS = 'The owner or the accountant starts sales posting.';

interface SetupGuideProps {
  restaurantId: string | null;
  today: string;
  /** The accounts, the payment names and the registers. */
  canSetUp: boolean;
  /** The start also posts entries, so it needs one more right. */
  canPost: boolean;
  /** The person can read the Deposit Match rules. */
  canSeeDepositMatch: boolean;
  /** The owner confirmed the start. The save can still fail. */
  onStart: () => void;
}

/** The page before the start: what changes, four steps, and the start. */
export function SetupGuide({ restaurantId, today, canSetUp, canPost, canSeeDepositMatch, onStart }: Readonly<SetupGuideProps>) {
  const [typedDate, setTypedDate] = useState<string | null>(null);
  const [limit, setLimit] = useState(DEFAULT_DIFFERENCE_LIMIT);
  // The database keeps a register choice only after the start.
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  const accounts = useSalesPostingAccounts(restaurantId);
  const tenders = usePosTenderNames(restaurantId);
  const savedSources = useSalesPostingSources(restaurantId);
  const thisMonth = useSalesDepositCount(restaurantId, monthStart(today));
  const depositMatch = useHasDepositMatchRule(restaurantId, canSeeDepositMatch);
  const actions = useSalesPostingActions(restaurantId);

  const depositsThisMonth = thisMonth.data?.count ?? 0;
  const startDate = typedDate ?? suggestStartDate(today, depositsThisMonth);
  const check = useStartDateCheck(restaurantId, startDate, thisMonth.isFetched);
  const sources = withChoices(savedSources.data ?? [], choices);
  const limitValue = limitOf(limit);
  const canStart = canSetUp && canPost;
  const nextMonth = nextMonthStart(today);

  const setup = { accounts: accounts.data ?? [], tenders: tenders.data ?? [], sources };
  const steps = setupSteps({ ...setup, startDate, depositCount: check.deposits?.count ?? null });
  // The count of the suggested date is not here at the first render, so this rule reads only the month.
  const firstOpenStep = depositsThisMonth > 0 || thisMonth.isError ? 'start-date' : unfinishedChoices(setup)[0]?.id;
  const firstDay = firstCheckedDay(startDate, today);
  // The first count of the month sets the default date, so the steps wait for it.
  const firstCount = { isLoading: !thisMonth.isFetched, error: null };
  const blockedBy = blockerOf({ startDate, limitValue, check });

  const start = () => {
    if (limitValue === null) return;
    onStart();
    actions.startPosting.mutate({ start_date: startDate, difference_limit: limitValue, sources: choices });
  };

  const accountProps = {
    accounts: accounts.data ?? [],
    canEdit: canSetUp,
    isSaving: actions.isSavingAccounts,
    onSave: actions.saveAccounts.mutate,
    heading: 'h4',
  } as const;

  const contents: Record<SetupStepId, ReactNode> = {
    'start-date': (
      <>
        {startDate === nextMonth && depositsThisMonth > 0 && (
          <p className="text-[14px] text-foreground">
            {countOf(depositsThisMonth, 'deposit')} of this month {depositsThisMonth === 1 ? 'is' : 'are'} already in a
            sales account. With a start in this month, those sales can count two times. So the page suggests{' '}
            {showDate(nextMonth)}.
          </p>
        )}
        <SettingsFields startDate={startDate} limit={limit} canEdit={canStart} onStartDate={setTypedDate} onLimit={setLimit} />
        <StartDateNotice
          check={check}
          suggestedDate={startDate < nextMonth ? nextMonth : null}
          canEdit={canStart}
          onUseDate={setTypedDate}
        />
        {firstDay && (
          <p className={HELP_TEXT}>
            The next steps read only the last weeks. A day before {showDate(firstDay)} can ask for one more choice after
            the start.
          </p>
        )}
      </>
    ),
    accounts: (
      <>
        <MainAccountsSection {...accountProps} onAdd={actions.addAccount.mutate} />
        <CategoriesSection {...accountProps} onReset={actions.resetCategories.mutate} />
      </>
    ),
    'payment-names': (
      <PaymentNamesSection
        tenders={tenders.data ?? []}
        sources={sources}
        canEdit={canSetUp}
        onSave={actions.saveTenderKind.mutate}
        heading="h4"
      />
    ),
    registers: (
      <SourcesPanel
        sources={sources}
        canEdit={canStart}
        isSaving={false}
        onSave={({ pos_source, is_on }) => setChoices((current) => ({ ...current, [pos_source]: is_on }))}
        heading="h4"
      />
    ),
  };

  return (
    <div className="space-y-6">
      <HowItWorks />
      <LoadState queries={[accounts, tenders, savedSources, firstCount]}>
        <section aria-labelledby="setup-title" className="space-y-3">
          <div>
            <h2 id="setup-title" className="text-[17px] font-semibold text-foreground">Set up in 4 steps</h2>
            <p className={HELP_TEXT}>
              Steps done: {steps.filter((step) => step.isDone).length} of {steps.length}. No sale goes in your books
              before you start.
            </p>
          </div>
          <Accordion
            type="single"
            collapsible
            defaultValue={firstOpenStep}
            className="space-y-2"
          >
            {steps.map((step, index) => (
              <AccordionItem key={step.id} value={step.id} className="rounded-xl border border-border/40 bg-background">
                <AccordionTrigger className="gap-3 px-4 py-3 text-left hover:no-underline">
                  <StepHeader step={step} number={index + 1} />
                </AccordionTrigger>
                <AccordionContent className="space-y-4 px-4">{contents[step.id]}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
          {depositMatch.data === false && (
            <p className={HELP_TEXT}>
              After the start, set up{' '}
              <Link to="/banking/deposit-match" target="_blank" rel="noopener" className="text-foreground underline">
                Deposit Match (opens a new tab)
              </Link>
              . Then each card deposit pays the sales of its day.
            </p>
          )}
          {canStart ? (
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <StartDialog
                trigger={
                  <Button
                    className={PRIMARY_BUTTON}
                    disabled={blockedBy !== null}
                    aria-describedby={blockedBy ? 'start-blocked-by' : undefined}
                  >
                    Start sales posting
                  </Button>
                }
                isOpen={isDialogOpen}
                startDate={startDate}
                depositCount={check.deposits?.count ?? 0}
                unfinishedSteps={unfinishedChoices(setup)}
                blockedBy={blockedBy}
                isSaving={actions.startPosting.isPending}
                error={actions.startPosting.error}
                onOpenChange={(isOpen) => {
                  // A new try does not show the error of the last one.
                  if (isOpen) {
                    actions.startPosting.reset();
                    // The date in the open dialog must not change when the page counts again.
                    setTypedDate(startDate);
                  }
                  setIsDialogOpen(isOpen);
                }}
                onStart={start}
              />
              {blockedBy && <p id="start-blocked-by" className={HELP_TEXT}>{blockedBy}</p>}
            </div>
          ) : (
            <p className={HELP_TEXT}>{WHO_STARTS}</p>
          )}
        </section>
      </LoadState>
    </div>
  );
}

function StepHeader({ step, number }: Readonly<{ step: SetupStep; number: number }>) {
  const Icon = step.isDone ? CircleCheck : Circle;
  // The {' '} values put a space between the parts in the name that a screen reader says.
  return (
    <span className="flex flex-1 items-center gap-3 min-w-0">
      <Icon
        className={`h-5 w-5 shrink-0 ${step.isDone ? 'text-success-strong' : 'text-muted-foreground'}`}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium text-foreground">{number}. {step.title}</span>{' '}
        <span className="block text-[13px] font-normal text-muted-foreground break-words">{step.summary}</span>
      </span>{' '}
      <span
        className={`text-[11px] px-1.5 py-0.5 rounded-md whitespace-nowrap ${
          step.isDone ? 'bg-success/10 text-success-strong' : 'bg-warning/10 text-foreground'
        }`}
      >
        {step.isDone ? 'Done' : 'Not done'}
      </span>
    </span>
  );
}

interface Blocker {
  startDate: string;
  limitValue: number | null;
  check: ReturnType<typeof useStartDateCheck>;
}

/** Why the owner cannot start now, or null. A step that is not done does not stop the start. */
function blockerOf({ startDate, limitValue, check }: Blocker): string | null {
  if (!isUsableStartDate(startDate)) return 'Choose a start date first.';
  if (limitValue === null) return 'Give a limit of zero or more in step 1.';
  if (check.hasError) return 'The page could not count the deposits. Try again in step 1.';
  if (!check.deposits || check.isRefreshing) return 'The page counts the deposits from the start date.';
  return null;
}
