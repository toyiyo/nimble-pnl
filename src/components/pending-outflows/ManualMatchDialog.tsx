import { useState, useMemo, useCallback, useEffect, memo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Search, Calendar, Link } from 'lucide-react';

import { MAX_MATCH_LINES, useExpenseMatchLines } from '@/hooks/useExpenseMatchLines';
import { usePendingOutflowMutations } from '@/hooks/usePendingOutflows';

import type { ExpenseMatchLine, PendingOutflow } from '@/types/pending-outflows';

import { MatchAmountDiffersError } from '@/lib/matchAmountDiffers';
import { parseLocalDate } from '@/lib/parseLocalDate';
import { cn } from '@/lib/utils';
import { formatCurrency } from '@/utils/pdfExport';

import { format } from 'date-fns';

import { CategoryChangeNotice } from './CategoryChangeNotice';

interface MatchRowDisplayValues {
  formattedAmount: string;
  formattedDate: string;
  displayName: string;
  description: string | null;
  institutionName: string | null;
  categoryName: string | null;
}

interface MatchRowProps {
  lineId: string;
  displayValues: MatchRowDisplayValues;
  isSelected: boolean;
  onSelect: (id: string) => void;
}

const MemoizedMatchRow = memo(function MemoizedMatchRow({
  lineId,
  displayValues,
  isSelected,
  onSelect,
}: MatchRowProps) {
  return (
    <button
      type="button"
      onClick={() => onSelect(lineId)}
      aria-pressed={isSelected}
      className={cn(
        'w-full p-3 rounded-xl border text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        isSelected ? 'border-foreground bg-muted/50' : 'border-border/40 bg-background hover:border-border',
      )}
    >
      <div className="flex gap-4 w-full">
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-medium text-foreground truncate">{displayValues.displayName}</span>
            {displayValues.categoryName && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground truncate max-w-[45%] shrink-0">
                {displayValues.categoryName}
              </span>
            )}
          </div>
          {displayValues.description && (
            <div className="text-[13px] text-muted-foreground truncate">{displayValues.description}</div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
            <span className="flex items-center gap-1 whitespace-nowrap">
              <Calendar className="h-3 w-3 shrink-0" />
              {displayValues.formattedDate}
            </span>
            {displayValues.institutionName && <span className="truncate min-w-0">{displayValues.institutionName}</span>}
          </div>
        </div>
        <span className="text-[14px] font-semibold text-foreground whitespace-nowrap shrink-0">
          {displayValues.formattedAmount}
        </span>
      </div>
    </button>
  );
}, (prev, next) => {
  return (
    prev.lineId === next.lineId &&
    prev.isSelected === next.isSelected &&
    prev.displayValues === next.displayValues &&
    prev.onSelect === next.onSelect
  );
});

function toDisplayValues(line: ExpenseMatchLine): MatchRowDisplayValues {
  return {
    formattedAmount: formatCurrency(Math.abs(line.amount)),
    formattedDate: format(parseLocalDate(line.line_date), 'MMM d, yyyy'),
    displayName: line.payee || line.description || 'Bank transaction',
    description: line.payee ? line.description : null,
    institutionName: line.institution_name,
    categoryName: line.category_name,
  };
}

function describeCount(shown: number, total: number): string {
  if (shown >= total) return `${total.toLocaleString('en-US')} ${total === 1 ? 'line' : 'lines'}`;
  const count = `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} lines.`;
  return shown >= MAX_MATCH_LINES ? `${count} Search to find the other lines.` : count;
}

interface ManualMatchDialogProps {
  isOpen: boolean;
  onClose: () => void;
  pendingOutflow: PendingOutflow;
  restaurantId: string;
}

export function ManualMatchDialog({
  isOpen,
  onClose,
  pendingOutflow,
  restaurantId,
}: ManualMatchDialogProps): React.JSX.Element {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [amountWarning, setAmountWarning] = useState<string | null>(null);

  // Store the scroll container element in state so the virtualizer re-initializes
  // when the dialog portal mounts. A plain ref would not trigger a re-render,
  // causing the virtualizer to see null and produce 0 items on first open.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);

  const {
    lines = [], totalCount, search, canShowMore, showMore, isLoading, isError, refreshFailed, isUpdating, refetch,
  } = useExpenseMatchLines({ restaurantId, pendingOutflowId: pendingOutflow.id, searchTerm });
  const { confirmMatch } = usePendingOutflowMutations();

  // A line that is not in the list cannot be the match.
  const selectedLine = lines.find((line) => line.bank_transaction_id === selectedLineId);

  const displayValuesMap = useMemo(
    () => new Map(lines.map((line) => [line.bank_transaction_id, toDisplayValues(line)])),
    [lines],
  );

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => 72,
    overscan: 10,
  });

  // The best line of a new search is at the top.
  useEffect(() => {
    if (scrollElement) scrollElement.scrollTop = 0;
  }, [search, scrollElement]);

  const handleSearch = (value: string) => {
    setSearchTerm(value);
    setAmountWarning(null);
  };

  const handleSelect = useCallback((id: string) => {
    setSelectedLineId(id);
    setAmountWarning(null);
  }, []);

  async function handleConfirm(): Promise<void> {
    if (!selectedLine) return;

    try {
      await confirmMatch.mutateAsync({
        pendingOutflowId: pendingOutflow.id,
        bankTransactionId: selectedLine.bank_transaction_id,
        confirmAmount: amountWarning !== null,
        showsDifference: true,
      });
    } catch (error) {
      if (error instanceof MatchAmountDiffersError) setAmountWarning(error.message);
      // The mutation's onError already shows a toast. Keep the dialog
      // open so the user can retry or pick a different transaction.
      return;
    }

    onClose();
  }

  function renderLines(): React.JSX.Element {
    if (isLoading) {
      return (
        <div className="p-2 space-y-2" role="status" aria-label="Loading transactions">
          {[1, 2, 3, 4].map((row) => <Skeleton key={row} className="h-16 w-full rounded-xl" />)}
        </div>
      );
    }
    if (isError) {
      return (
        <div className="text-center py-8 space-y-3" role="alert">
          <p className="text-[14px] text-foreground">The bank lines did not load.</p>
          <Button variant="outline" className="h-9 px-4 rounded-lg text-[13px] font-medium" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      );
    }
    if (lines.length === 0) {
      return (
        <p className="text-center text-muted-foreground py-8 px-4 text-[14px]">
          {searchTerm.trim() ? 'No transactions match your search' : 'No transactions can match this expense'}
        </p>
      );
    }
    return (
      <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const lineId = lines[virtualRow.index]?.bank_transaction_id;
          const displayValues = lineId && displayValuesMap.get(lineId);
          if (!displayValues) return null;

          return (
            <div
              key={lineId}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start}px)`,
                padding: '4px 8px',
              }}
            >
              <MemoizedMatchRow
                lineId={lineId}
                displayValues={displayValues}
                isSelected={selectedLineId === lineId}
                onSelect={handleSelect}
              />
            </div>
          );
        })}
      </div>
    );
  }

  let statusText = '';
  if (refreshFailed) statusText = 'The refresh failed. These lines can be old.';
  else if (lines.length > 0) statusText = isUpdating ? 'Searching...' : describeCount(lines.length, totalCount);

  let confirmLabel = 'Confirm Match';
  if (amountWarning) confirmLabel = 'Match anyway';
  if (confirmMatch.isPending) confirmLabel = 'Confirming...';

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-3xl h-[90vh] w-[95vw] sm:w-full p-0 flex flex-col gap-0 border-border/40">
        <DialogHeader className="px-4 sm:px-6 pt-4 sm:pt-6 pb-4 shrink-0 border-b border-border/40 text-left">
          <div className="flex items-center gap-3 pr-6">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center shrink-0">
              <Link className="h-5 w-5 text-foreground" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-[17px] font-semibold text-foreground">Manual Match Transaction</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5 break-words">
                Match with: <strong className="break-words">{pendingOutflow.vendor_name}</strong>,{' '}
                {formatCurrency(Math.abs(pendingOutflow.amount))},{' '}
                {format(parseLocalDate(pendingOutflow.issue_date), 'MMM d, yyyy')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 flex flex-col px-4 sm:px-6 py-4 gap-3">
          <div className="shrink-0">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search by payee, description, date, or amount..."
                value={searchTerm}
                onChange={(e) => handleSearch(e.target.value)}
                className="pl-10 h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                aria-label="Search transactions"
              />
            </div>
            <div className="flex items-center justify-between gap-3 mt-1 px-1 min-h-9">
              <p className="text-[13px] text-muted-foreground" role="status">
                {statusText}
              </p>
              {refreshFailed && (
                <Button
                  variant="ghost"
                  className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground shrink-0"
                  onClick={() => refetch()}
                >
                  Try again
                </Button>
              )}
              {canShowMore && !refreshFailed && (
                <Button
                  variant="ghost"
                  className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground shrink-0"
                  onClick={showMore}
                  disabled={isUpdating}
                >
                  Show more
                </Button>
              )}
            </div>
          </div>

          {/* The flex height is a real height, so the virtualizer can calculate the visible rows. */}
          <div
            ref={setScrollElement}
            className="flex-1 min-h-0 rounded-xl border border-border/40 overflow-auto"
            aria-busy={isLoading || isUpdating}
          >
            {renderLines()}
          </div>
        </div>

        <div className="px-4 sm:px-6 shrink-0 space-y-2" role="status">
          {selectedLine && (
            <CategoryChangeNotice
              lineCategoryId={selectedLine.category_id}
              lineCategoryName={selectedLine.category_name}
              expenseCategoryId={pendingOutflow.category_id}
              expenseCategoryName={pendingOutflow.chart_account?.account_name}
              hasLoanOrAsset={selectedLine.has_loan_or_asset}
            />
          )}
        </div>
        {amountWarning && (
          <p role="alert" className="mx-4 sm:mx-6 mt-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[13px] text-foreground">
            The amounts differ. {amountWarning}
          </p>
        )}

        <div className="flex items-center justify-between gap-2 px-4 sm:px-6 py-4 shrink-0">
          <Button
            variant="ghost"
            onClick={onClose}
            className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={!selectedLine || isUpdating || refreshFailed || confirmMatch.isPending}
            className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
