import { useCallback, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { Button } from '@/components/ui/button';

import type { CommissionItemCandidate } from '@/hooks/useCommissions';

import { recentSalesRange } from '@/lib/commissions/itemRules';
import { toBusinessDay } from '@/lib/restaurantClock';
import { commissionItemKey, validateSetupRules, type SetupRuleRow } from '@/lib/commissions/ruleValidation';

import { ItemCombobox } from './ItemCombobox';
import { LoginMatchStep } from './LoginMatchStep';
import { PayoutCheckStep } from './PayoutCheckStep';
import { RuleRow } from './RuleRow';

type SetupStep = 1 | 2 | 3;

interface PickedRow extends SetupRuleRow {
  sold: number;
  touched: boolean;
}

interface CommissionSetupProps {
  restaurantId: string | undefined;
  /** The restaurant IANA time zone. Step 3 dates use it (D9). */
  timeZone: string | null | undefined;
  canEdit: boolean;
}

interface StepProps {
  step: SetupStep;
  title: string;
  active: boolean;
  done: boolean;
  summary?: string;
  onOpen?: () => void;
  headingRef?: (el: HTMLHeadingElement | null) => void;
  children?: ReactNode;
}

/** One numbered step. A done step folds to a summary line that opens again. */
function Step({ step, title, active, done, summary, onOpen, headingRef, children }: Readonly<StepProps>) {
  const headingId = `commission-setup-step-${step}`;
  const sectionId = `${headingId}-section`;
  return (
    <li aria-current={active ? 'step' : undefined} className="border-b border-border/40 last:border-b-0">
      <section id={sectionId} aria-labelledby={headingId} className="px-6 py-5">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold ${
              active ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground'
            }`}
          >
            {step}
          </span>
          <div className="min-w-0 flex-1 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id={headingId}
                ref={headingRef}
                tabIndex={-1}
                className={`text-[15px] font-semibold outline-none ${active ? 'text-foreground' : 'text-muted-foreground'}`}
              >
                <span className="sr-only">Step {step}: </span>
                {title}
              </h2>
              {done && !active && onOpen && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onOpen}
                  aria-expanded={false}
                  aria-controls={sectionId}
                  aria-label={`Change step ${step}: ${title}`}
                  className="h-8 px-3 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
                >
                  Change
                </Button>
              )}
            </div>
            {done && !active && summary && <p className="text-[13px] text-muted-foreground">{summary}</p>}
            {active && children}
          </div>
        </div>
      </section>
    </li>
  );
}

/**
 * The first-visit setup (D9). Step 1 picks the items and their rates. Step 2 matches the POS names.
 * Step 3 previews the payout and turns commissions on.
 */
export function CommissionSetup({ restaurantId, timeZone, canEdit }: Readonly<CommissionSetupProps>) {
  const [step, setStep] = useState<SetupStep>(1);
  const [maxStep, setMaxStep] = useState<SetupStep>(1);
  const [rows, setRows] = useState<PickedRow[]>([]);
  const headingRefs = useRef<Partial<Record<SetupStep, HTMLHeadingElement | null>>>({});

  // The same 30 business days as the Items and People tabs.
  const since = useMemo(() => recentSalesRange(toBusinessDay(new Date(), timeZone ?? '')).start, [timeZone]);
  const check = useMemo(() => validateSetupRules(rows), [rows]);
  const pickedKeys = useMemo(() => new Set(rows.map((r) => commissionItemKey(r.item_name))), [rows]);

  const openStep = useCallback((next: SetupStep) => {
    setStep(next);
    setMaxStep((prev) => (next > prev ? next : prev));
    // Move the focus to the heading of the step that opens (D9).
    requestAnimationFrame(() => headingRefs.current[next]?.focus());
  }, []);

  const handlePick = useCallback((candidate: CommissionItemCandidate) => {
    setRows((prev) =>
      prev.some((r) => commissionItemKey(r.item_name) === commissionItemKey(candidate.item_name))
        ? prev
        : [...prev, { item_name: candidate.item_name, rate_type: 'flat', rate: '', sold: candidate.quantity, touched: false }],
    );
  }, []);

  const handleChange = useCallback((row: SetupRuleRow) => {
    setRows((prev) => prev.map((r) => (r.item_name === row.item_name ? { ...r, ...row } : r)));
  }, []);

  const handleBlur = useCallback((itemName: string) => {
    setRows((prev) => prev.map((r) => (r.item_name === itemName && !r.touched ? { ...r, touched: true } : r)));
  }, []);

  const handleRemove = useCallback((itemName: string) => {
    setRows((prev) => prev.filter((r) => r.item_name !== itemName));
  }, []);

  const handleStep1Submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!check.canContinue) {
      setRows((prev) => prev.map((r) => ({ ...r, touched: true })));
      return;
    }
    openStep(2);
  };

  const itemNames = useMemo(() => rows.map((r) => r.item_name), [rows]);

  // Next is always enabled. A POS name with no match is not an error (D9).
  const handleStep2Submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    openStep(3);
  };

  const step1Summary =
    rows.length === 1 ? `1 item: ${rows[0].item_name}` : `${rows.length} items: ${rows.map((r) => r.item_name).join(', ')}`;

  return (
    <div aria-label="Set up commissions" role="region" data-testid="commissions-setup" className="rounded-xl border border-border/40 bg-background">
      <ol className="list-none">
        <Step
          step={1}
          title="Pick the items"
          active={step === 1}
          done={maxStep > 1}
          summary={step1Summary}
          onOpen={() => openStep(1)}
          headingRef={(el) => {
            headingRefs.current[1] = el;
          }}
        >
          <form onSubmit={handleStep1Submit} noValidate className="space-y-4">
            <ItemCombobox
              restaurantId={restaurantId}
              since={since}
              canEdit={canEdit}
              pickedKeys={pickedKeys}
              onPick={handlePick}
            />
            {rows.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">Add the items that pay a commission.</p>
            ) : (
              <div className="space-y-3">
                {rows.map((row, i) => (
                  <RuleRow
                    key={commissionItemKey(row.item_name)}
                    row={row}
                    soldCount={row.sold}
                    error={check.errors[i]}
                    showError={row.touched}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    onRemove={handleRemove}
                  />
                ))}
              </div>
            )}
            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={!check.canContinue}
                className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
              >
                Next
              </Button>
            </div>
          </form>
        </Step>
        <Step
          step={2}
          title="Match POS names to employees"
          active={step === 2}
          done={maxStep > 2}
          summary="Matches save when you confirm them."
          onOpen={() => openStep(2)}
          headingRef={(el) => {
            headingRefs.current[2] = el;
          }}
        >
          <form onSubmit={handleStep2Submit} noValidate className="space-y-4">
            <LoginMatchStep restaurantId={restaurantId} since={since} itemNames={itemNames} canEdit={canEdit} />
            <div className="flex justify-end">
              <Button
                type="submit"
                className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
              >
                Next
              </Button>
            </div>
          </form>
        </Step>
        <Step
          step={3}
          title="Check the payout"
          active={step === 3}
          done={false}
          headingRef={(el) => {
            headingRefs.current[3] = el;
          }}
        >
          <PayoutCheckStep restaurantId={restaurantId} timeZone={timeZone} rules={check.rules} canEdit={canEdit} />
        </Step>
      </ol>
    </div>
  );
}
