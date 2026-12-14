import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { useCommissionPreview, useSaveCommissionRules, type PreviewRule } from '@/hooks/useCommissions';
import { useEmployees } from '@/hooks/useEmployees';
import { useToast } from '@/hooks/use-toast';

import {
  buildTurnOnRules,
  commissionSetupDates,
  formatPreviewRange,
  formatStartLine,
} from '@/lib/commissions/commissionDates';
import { summarizeCommissionPreview } from '@/lib/commissions/commissionPreview';
import { formatCurrency } from '@/utils/payrollCalculations';

interface PayoutCheckStepProps {
  restaurantId: string | undefined;
  timeZone: string | null | undefined;
  rules: PreviewRule[];
  canEdit: boolean;
}

function peopleText(count: number): string {
  return count === 1 ? '1 person' : `${count} people`;
}

/**
 * Setup step 3 (D9). It previews the last full week with the step 1 rates.
 * "Turn on commissions" saves all rules in one upsert, with the current week start.
 */
export function PayoutCheckStep({ restaurantId, timeZone, rules, canEdit }: Readonly<PayoutCheckStepProps>) {
  const { toast } = useToast();
  // The dates are fixed when the step opens, so the preview key does not change at midnight.
  const [dates] = useState(() => commissionSetupDates(new Date(), timeZone));
  const preview = useCommissionPreview(restaurantId, dates.previewStart, dates.previewEnd, rules, true);
  const {
    employees,
    loading: employeesLoading,
    error: employeesError,
    refetch: refetchEmployees,
  } = useEmployees(restaurantId ?? null, {
    status: 'all',
  });
  const saveRules = useSaveCommissionRules(restaurantId);

  const employeeNames = useMemo(() => new Map(employees.map((e) => [e.id, e.name])), [employees]);
  const summary = useMemo(() => summarizeCommissionPreview(preview.data, employeeNames), [preview.data, employeeNames]);
  const range = formatPreviewRange(dates.previewStart, dates.previewEnd);

  const handleTurnOn = () => {
    saveRules.mutate(buildTurnOnRules(rules, dates.startDate), {
      onSuccess: () => toast({ title: 'Commissions are on' }),
      onError: () =>
        toast({
          title: 'Commissions did not turn on',
          description: 'Check your connection and try again.',
          variant: 'destructive',
        }),
    });
  };

  let body: ReactNode;
  if (preview.isLoading || employeesLoading) {
    body = (
      <div className="space-y-3" aria-busy="true" aria-label="Loading the payout preview">
        <Skeleton className="h-10 w-48 rounded-lg" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    );
  } else if (preview.error || employeesError) {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted-foreground">
        <p role="alert">The payout preview could not load.</p>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            void preview.refetch();
            void refetchEmployees();
          }}
          className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          Try again
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-4">
        <div aria-live="polite" className="space-y-1">
          <p className="text-[13px] text-muted-foreground">
            Example: with these rates, {range} comes to
          </p>
          <p className="text-[28px] font-semibold tabular-nums text-foreground">
            {formatCurrency(summary.totalCents)}
            <span className="ml-2 text-[13px] font-normal text-muted-foreground">
              for {peopleText(summary.people.length)}
            </span>
          </p>
        </div>
        {summary.people.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            No matched employee sold these items from {range}.
          </p>
        ) : (
          <ul aria-label={`Payout for ${range}`} className="divide-y divide-border/40 rounded-xl border border-border/40">
            {summary.people.map((person) => (
              <li
                key={person.employeeId}
                className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="text-[14px] font-medium text-foreground">{person.name}</span>
                <span className="flex items-center gap-4 text-[13px] text-muted-foreground tabular-nums">
                  <span>{person.items === 1 ? '1 item' : `${person.items} items`}</span>
                  <span className="w-20 text-right text-[14px] text-foreground">{formatCurrency(person.cents)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {summary.unmatchedNames > 0 && (
          <p className="text-[13px] text-muted-foreground">
            {summary.unmatchedNames === 1 ? '1 POS name has' : `${summary.unmatchedNames} POS names have`}{' '}
            {formatCurrency(summary.unmatchedCents)} in commission and no match. Match them later on the People tab.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {body}
      {/* The footer stays visible on a small screen (D9 Mobile). */}
      <div className="sticky bottom-0 -mx-6 flex flex-col gap-3 border-t border-border/40 bg-background px-6 py-3 sm:static sm:mx-0 sm:flex-row sm:items-center sm:justify-between sm:border-0 sm:p-0">
        <p className="text-[13px] text-muted-foreground">{formatStartLine(dates.startDate)}</p>
        <Button
          type="button"
          onClick={handleTurnOn}
          disabled={!canEdit || rules.length === 0 || saveRules.isPending}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          {saveRules.isPending ? 'Turning on…' : 'Turn on commissions'}
        </Button>
      </div>
    </div>
  );
}
