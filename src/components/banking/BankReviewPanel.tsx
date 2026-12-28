import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { ArrowLeftRight, Clock, Copy } from 'lucide-react';

import { useBankFeedRepairPreview, useOldPendingLines } from '@/hooks/useBankFeed';
import { useBankReviewMutations, usePossibleDuplicates, type DuplicateLine } from '@/hooks/useBankReview';
import { useBankTransferMutations, useOpenBankTransfers, useTransferSuggestions } from '@/hooks/useBankTransfers';
import { useTransferClearingPreview } from '@/hooks/useTransferClearingRepair';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

import { BankFeedChangesSection } from './BankFeedChangesSection';
import { BankFeedRepairDialog } from './BankFeedRepairDialog';
import { ExcludeTransactionDialog } from './ExcludeTransactionDialog';
import { REVIEW_PAGE, REVIEW_SECTION_CLASS, ROW_CLASS, SMALL_BUTTON_CLASS, SectionTitle, ShowMore } from './reviewSection';
import { TransferClearingRepairDialog } from './TransferClearingRepairDialog';

interface BankReviewPanelProps {
  restaurantId: string | null | undefined;
  isOwner?: boolean;
  canEdit?: boolean;
}

/** Suggestions above the review list. Nothing changes until the user accepts. */
export function BankReviewPanel({ restaurantId, isOwner = false, canEdit = false }: Readonly<BankReviewPanelProps>) {
  const suggestions = useTransferSuggestions(restaurantId);
  const openTransfers = useOpenBankTransfers(restaurantId);
  const duplicates = usePossibleDuplicates(restaurantId);
  const clearing = useTransferClearingPreview(restaurantId, isOwner);
  const feedRepair = useBankFeedRepairPreview(restaurantId, isOwner);
  const oldPending = useOldPendingLines(restaurantId);
  const { accept, undo } = useBankTransferMutations();
  const { dismissDuplicates } = useBankReviewMutations();
  const [shown, setShown] = useState({ suggestions: REVIEW_PAGE, open: REVIEW_PAGE, duplicates: REVIEW_PAGE });
  const [showClearing, setShowClearing] = useState(false);
  const [showFeedRepair, setShowFeedRepair] = useState(false);
  const [lineToExclude, setLineToExclude] = useState<DuplicateLine | null>(null);

  const hasError = suggestions.error || openTransfers.error || duplicates.error || clearing.error || feedRepair.error || oldPending.error;
  const suggestionRows = suggestions.data ?? [];
  const openRows = openTransfers.data ?? [];
  const duplicateGroups = duplicates.data ?? [];

  const openFeedRepair = () => {
    setShowFeedRepair(true);
    void feedRepair.refetch();
  };

  const hasClearing = isOwner && !!clearing.data?.accounts.some((account) => account.is_active);

  // Each section shows only when it has rows. The list below has its own loading and empty states.
  // The suggestions and reports have no loading state: a skeleton that then goes away moves the list.
  return (
    <div className="mb-6 space-y-4 empty:hidden">
      <BankFeedChangesSection restaurantId={restaurantId} isOwner={isOwner} canEdit={canEdit} />
      {isOwner && !!feedRepair.data?.total && (
        <div className={ROW_CLASS}>
          <p className="text-[13px] text-muted-foreground">
            {feedRepair.data.total} older {feedRepair.data.total === 1 ? 'transaction differs' : 'transactions differ'} from the bank. Nothing changes until you confirm.
          </p>
          <Button variant="outline" className={SMALL_BUTTON_CLASS} aria-label="Check the older transactions" onClick={openFeedRepair}>
            Check
          </Button>
        </div>
      )}
      {oldPending.data?.map((bank) => (
        <p key={bank.connected_bank_id} className="text-[13px] text-muted-foreground">
          {bank.line_count} {bank.line_count === 1 ? 'transaction' : 'transactions'} in {bank.bank_name} {bank.line_count === 1 ? 'is' : 'are'} pending
          for more than 14 days. Compare with your bank statement. Exclude what the bank canceled.
        </p>
      ))}
      {hasError && (
        <p className="text-[13px] text-destructive" role="alert">
          Some suggestions and reports did not load. Your transactions are below.
        </p>
      )}
      {suggestionRows.length > 0 && (
        <section className={REVIEW_SECTION_CLASS} aria-label="Possible transfers">
          <SectionTitle icon={ArrowLeftRight} title="Possible transfers and card payments" count={suggestionRows.length} />
          <div className="p-4 space-y-2">
            {suggestionRows.slice(0, shown.suggestions).map((row) => (
              <div key={row.outflow_id} className={ROW_CLASS}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">
                    {formatCurrency(row.amount)} from {row.outflow_bank} to {row.inflow_bank}
                  </p>
                  <p className="text-[13px] text-muted-foreground truncate">
                    {formatDateOnly(row.outflow_date)} {row.outflow_description} → {formatDateOnly(row.inflow_date)} {row.inflow_description}
                  </p>
                  {row.other_choices > 0 && (
                    <p className="text-[13px] text-muted-foreground">Other transactions also have this amount. Check the dates.</p>
                  )}
                </div>
                <Button
                  variant="outline"
                  className={SMALL_BUTTON_CLASS}
                  disabled={accept.isPending}
                  aria-label={`Accept the transfer of ${formatCurrency(row.amount)} from ${row.outflow_bank} to ${row.inflow_bank}`}
                  onClick={() => accept.mutate({ firstId: row.outflow_id, secondId: row.inflow_id })}
                >
                  Accept
                </Button>
              </div>
            ))}
            <ShowMore
              total={suggestionRows.length}
              shown={shown.suggestions}
              onClick={() => setShown((value) => ({ ...value, suggestions: value.suggestions + REVIEW_PAGE }))}
            />
          </div>
        </section>
      )}

      {duplicateGroups.length > 0 && (
        <section className={REVIEW_SECTION_CLASS} aria-label="Possible duplicates">
          <SectionTitle icon={Copy} title="Possible duplicates" count={duplicateGroups.length} />
          <div className="p-4 space-y-2">
            {duplicateGroups.slice(0, shown.duplicates).map((group) => (
              <div key={group[0].group_key} className="p-3 rounded-lg border border-border/40 bg-background space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[14px] font-medium text-foreground">
                    {group.length} transactions of {formatCurrency(group[0].amount)} on {formatDateOnly(group[0].entry_date)} in {group[0].bank_name}
                  </p>
                  <Button
                    variant="ghost"
                    className={SMALL_BUTTON_CLASS}
                    disabled={dismissDuplicates.isPending}
                    onClick={() => dismissDuplicates.mutate(group.map((line) => line.bank_transaction_id))}
                  >
                    Keep all
                  </Button>
                </div>
                {group.map((line) => (
                  <div key={line.bank_transaction_id} className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-[13px] text-muted-foreground">
                      {line.description}{line.is_categorized ? ' · In the books' : ' · For review'}
                    </p>
                    <Button
                      variant="outline"
                      className={SMALL_BUTTON_CLASS}
                      aria-label={`Exclude ${line.description} as a duplicate`}
                      onClick={() => setLineToExclude(line)}
                    >
                      Exclude
                    </Button>
                  </div>
                ))}
              </div>
            ))}
            <ShowMore
              total={duplicateGroups.length}
              shown={shown.duplicates}
              onClick={() => setShown((value) => ({ ...value, duplicates: value.duplicates + REVIEW_PAGE }))}
            />
          </div>
        </section>
      )}

      {openRows.length > 0 && (
        <section className={REVIEW_SECTION_CLASS} aria-label="Transfers that wait for the other side">
          <SectionTitle icon={Clock} title="Transfers that wait for the other side" count={openRows.length} />
          <div className="p-4 space-y-2">
            {openRows.slice(0, shown.open).map((row) => (
              <div key={row.bank_transaction_id} className={ROW_CLASS}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">
                    {formatCurrency(Math.abs(row.amount))} {row.amount < 0 ? 'to' : 'from'} {row.other_bank_name}
                  </p>
                  <p className="text-[13px] text-muted-foreground truncate">
                    {formatDateOnly(row.entry_date)} {row.description} · {row.bank_name}. {row.other_side_id ? 'A transaction in the other account fits.' : 'It is in your books.'}
                  </p>
                </div>
                <div className="flex gap-2">
                  {row.other_side_id && (
                    <Button
                      variant="outline"
                      className={SMALL_BUTTON_CLASS}
                      disabled={accept.isPending}
                      aria-label={`Join the other side of the transfer of ${formatCurrency(Math.abs(row.amount))} with ${row.other_bank_name}`}
                      onClick={() => accept.mutate({ firstId: row.bank_transaction_id, secondId: row.other_side_id! })}
                    >
                      Join the other side
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className={SMALL_BUTTON_CLASS}
                    disabled={undo.isPending}
                    aria-label={`Undo the transfer of ${formatCurrency(Math.abs(row.amount))} with ${row.other_bank_name}`}
                    onClick={() => undo.mutate({ transactionId: row.bank_transaction_id, reason: 'Undo by the user' })}
                  >
                    Undo
                  </Button>
                </div>
              </div>
            ))}
            <ShowMore
              total={openRows.length}
              shown={shown.open}
              onClick={() => setShown((value) => ({ ...value, open: value.open + REVIEW_PAGE }))}
            />
          </div>
        </section>
      )}

      {hasClearing && (
        <div className={ROW_CLASS}>
          <p className="text-[13px] text-muted-foreground">
            Your books use old transfer accounts. Check them and record the transfers correctly.
          </p>
          <Button variant="outline" className={SMALL_BUTTON_CLASS} onClick={() => setShowClearing(true)}>Check</Button>
        </div>
      )}

      {showFeedRepair && restaurantId && feedRepair.data && (
        <BankFeedRepairDialog
          restaurantId={restaurantId}
          preview={feedRepair.data}
          isFetching={feedRepair.isFetching}
          onClose={() => setShowFeedRepair(false)}
        />
      )}
      {showClearing && restaurantId && clearing.data && (
        <TransferClearingRepairDialog
          restaurantId={restaurantId}
          preview={clearing.data}
          isFetching={clearing.isFetching}
          onClose={() => setShowClearing(false)}
        />
      )}
      {lineToExclude && (
        <ExcludeTransactionDialog
          transaction={{ id: lineToExclude.bank_transaction_id, description: lineToExclude.description }}
          defaultReason="Duplicate"
          onClose={() => setLineToExclude(null)}
        />
      )}
    </div>
  );
}
