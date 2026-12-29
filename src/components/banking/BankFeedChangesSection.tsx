import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { RefreshCw } from 'lucide-react';

import { useBankFeedChanges, useBankFeedMutations, type BankFeedChange } from '@/hooks/useBankFeed';

import { changeText, nextStep } from '@/lib/bankFeedText';
import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

import { BankDialogShell, GHOST_BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from './BankDialogShell';
import { REVIEW_PAGE, REVIEW_SECTION_CLASS, ROW_CLASS, SMALL_BUTTON_CLASS, SectionTitle, ShowMore } from './reviewSection';

interface BankFeedChangesSectionProps {
  restaurantId: string | null | undefined;
  isOwner: boolean;
  canEdit: boolean;
}

/** Changes from the bank that the sync does not apply alone. */
export function BankFeedChangesSection({ restaurantId, isOwner, canEdit }: Readonly<BankFeedChangesSectionProps>) {
  const { data, isLoading, error, refetch } = useBankFeedChanges(restaurantId);
  const { accept, dismiss } = useBankFeedMutations();
  const [shown, setShown] = useState(REVIEW_PAGE);
  const [splitToAccept, setSplitToAccept] = useState<BankFeedChange | null>(null);
  // The restaurant where this user finished a change. Its last row needs a place for the focus.
  const [finishedFor, setFinishedFor] = useState<typeof restaurantId>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const doneRef = useRef<HTMLOutputElement>(null);

  // A confirm is for the change that the user saw. When that change goes away, the dialog closes and stays closed.
  const isSplitListed = !error && !!splitToAccept && !!data?.rows?.some((row) =>
    row.bank_transaction_id === splitToAccept.bank_transaction_id
    && row.new_status === splitToAccept.new_status && row.new_amount === splitToAccept.new_amount
    && row.split_key === splitToAccept.split_key);
  useEffect(() => {
    if (!isSplitListed) setSplitToAccept(null);
  }, [isSplitListed]);

  const isDone = !!finishedFor && finishedFor === restaurantId && !!data && !data.rows?.length;
  useEffect(() => {
    // Do not take the focus from a control that the user went to.
    if (isDone && document.activeElement === document.body) doneRef.current?.focus();
  }, [isDone]);

  if (isLoading) return <Skeleton className="h-16 rounded-xl" aria-label="The changes from the bank load" />;
  if (error) {
    return (
      <div className={ROW_CLASS} role="alert">
        <p className="text-[13px] text-destructive">The changes from the bank did not load.</p>
        <Button variant="outline" className={SMALL_BUTTON_CLASS} onClick={() => refetch()}>Try again</Button>
      </div>
    );
  }
  if (isDone) {
    return (
      <output ref={doneRef} tabIndex={-1} className="block text-[13px] text-muted-foreground focus:outline-none">
        No change from the bank waits for you now.
      </output>
    );
  }
  if (!data?.rows?.length) return null;

  const isPending = accept.isPending || dismiss.isPending;
  // The row and its buttons go away, so the focus needs a place that stays.
  const options = {
    onSuccess: () => {
      setFinishedFor(restaurantId);
      // Do not take the focus from a control outside this section.
      const active = document.activeElement;
      if (active === document.body || sectionRef.current?.contains(active)) sectionRef.current?.focus();
    },
  };
  const handleAccept = (row: BankFeedChange) => {
    if (row.reason === 'split') setSplitToAccept(row);
    else accept.mutate(row, options);
  };
  const handleConfirmSplit = () => {
    if (!splitToAccept) return;
    accept.mutate(splitToAccept, options);
    setSplitToAccept(null);
  };

  return (
    <section ref={sectionRef} tabIndex={-1} className={`${REVIEW_SECTION_CLASS} focus:outline-none`} aria-label="Changes from the bank">
      <SectionTitle icon={RefreshCw} title="Changes from the bank" count={data.total} />
      <div className="p-4 space-y-2">
        {data.rows.slice(0, shown).map((row) => {
          const subject = `${row.description}, ${changeText(row)}`;
          return (
            <div key={row.bank_transaction_id} className={ROW_CLASS}>
              <div className="min-w-0">
                <p className="text-[14px] font-medium text-foreground">{changeText(row)}</p>
                <p className="text-[13px] text-muted-foreground truncate">
                  {formatDateOnly(row.entry_date)} {row.description} · {row.bank_name}
                </p>
                <p className="text-[13px] text-foreground">{nextStep(row, isOwner)}</p>
              </div>
              {canEdit && (
                <div className="flex shrink-0 gap-2">
                  {row.can_accept && (
                    <Button
                      variant="outline"
                      className={SMALL_BUTTON_CLASS}
                      disabled={isPending}
                      aria-label={`Accept: ${subject}`}
                      onClick={() => handleAccept(row)}
                    >
                      Accept
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className={SMALL_BUTTON_CLASS}
                    disabled={isPending}
                    aria-label={`Keep as is: ${subject}`}
                    onClick={() => dismiss.mutate(row, options)}
                  >
                    Keep as is
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        <ShowMore total={data.rows.length} shown={shown} onClick={() => setShown(shown + REVIEW_PAGE)} />
        {shown >= data.rows.length && data.total > data.rows.length && (
          <p className="text-[13px] text-muted-foreground">The first {data.rows.length} of {data.total} changes show here.</p>
        )}
      </div>

      <BankDialogShell
        open={splitToAccept !== null}
        onClose={() => setSplitToAccept(null)}
        icon={RefreshCw}
        title="Accept a change of a split transaction"
        description={splitToAccept?.description ?? ''}
        footer={
          <>
            <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={() => setSplitToAccept(null)}>Cancel</Button>
            <Button className={PRIMARY_BUTTON_CLASS} onClick={handleConfirmSplit}>
              {splitToAccept?.step === 'void' ? 'Exclude the transaction' : 'Delete the split'}
            </Button>
          </>
        }
      >
        <p className="text-[14px] text-foreground">
          {splitToAccept?.step === 'void'
            ? `The bank canceled this transaction of ${formatCurrency(splitToAccept.amount)}. This reverses its entry and excludes it.`
            : `Your split has a total of ${formatCurrency(Math.abs(splitToAccept?.amount ?? 0))}. The bank total is ${formatCurrency(Math.abs(splitToAccept?.new_amount ?? 0))}. This deletes the split and puts the transaction in the review list.`}
        </p>
      </BankDialogShell>
    </section>
  );
}
