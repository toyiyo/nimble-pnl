import { memo } from "react";
import { BankTransaction } from "@/hooks/useBankTransactions";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Check, Edit, Trash2, FileText, Split, CheckCircle2, MoreVertical, Sparkles, Settings2, ArrowLeftRight, EyeOff, Undo2 } from "lucide-react";
import { isCanceledByBank } from "@/lib/bankFeedText";
import { LinkedInfoResult } from "@/lib/bankTransactionLinkedInfo";
import { BankAccountInfo } from "./BankAccountInfo";
import { TransactionBadges } from "./TransactionBadges";
import { LinkedInfoSubtitle } from "./LinkedInfoSubtitle";
import { AIConfidenceBadge } from "./AIConfidenceBadge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// A pending-outflow match candidate for one row, ready to show and confirm.
export interface PendingOutflowMatchDisplay {
  pendingOutflowId: string;
  vendorName: string;
  referenceNumber: string | null;
}

// Pre-computed values passed from parent to avoid per-row computation
export interface TransactionDisplayValues {
  isNegative: boolean;
  formattedAmount: string;
  formattedDate: string;
  suggestedCategoryName?: string;
  currentCategoryName?: string;
  hasSuggestion: boolean;
  /** 'AI' or 'Rule' when automation posted the line. */
  postedLabel?: 'AI' | 'Rule' | null;
  /** The app recorded this transfer with no click. */
  isAutoTransfer?: boolean;
  linkedInfo?: LinkedInfoResult | null;
  pendingOutflowMatch?: PendingOutflowMatchDisplay | null;
}

export interface MemoizedTransactionRowProps {
  transaction: BankTransaction;
  status: 'for_review' | 'categorized' | 'excluded';
  displayValues: TransactionDisplayValues;
  isSelectionMode: boolean;
  isSelected: boolean;
  isCategorizing?: boolean;
  isConfirmingMatch?: boolean;
  isUndoingTransfer?: boolean;
  // Callbacks - passed from parent, should be stable (wrapped in useCallback)
  onSelectionToggle: (id: string, event: React.MouseEvent) => void;
  onQuickAccept: (transaction: BankTransaction) => void;
  onUndo: (proposalId: string) => void;
  onOpenDetail: (transaction: BankTransaction) => void;
  onOpenSplit: (transaction: BankTransaction) => void;
  onOpenDelete: (transaction: BankTransaction) => void;
  onCreateRule: (transaction: BankTransaction) => void;
  onConfirmMatch: (transactionId: string, pendingOutflowId: string) => void;
  onRecordTransfer: (transaction: BankTransaction) => void;
  onUndoTransfer: (transactionId: string) => void;
  onExclude: (transaction: BankTransaction) => void;
  onUndoExclude: (transactionId: string) => void;
}

// Column widths - must match BankTransactionList header
const COLUMN_WIDTHS = {
  checkbox: 'w-[50px]',
  date: 'w-[110px]',
  description: 'flex-1 min-w-[180px]',
  payee: 'w-[120px] hidden md:block',
  bankAccount: 'w-[140px] hidden lg:block',
  amount: 'w-[100px] text-right',
  category: 'w-[140px] hidden lg:block',
  reason: 'w-[120px] hidden lg:block',
  actions: 'w-[60px] text-right',
};

export const MemoizedTransactionRow = memo(function MemoizedTransactionRow({
  transaction,
  status,
  displayValues,
  isSelectionMode,
  isSelected,
  isCategorizing = false,
  isConfirmingMatch = false,
  isUndoingTransfer = false,
  onSelectionToggle,
  onQuickAccept,
  onOpenDetail,
  onOpenSplit,
  onOpenDelete,
  onCreateRule,
  onConfirmMatch,
  onUndo,
  onRecordTransfer,
  onUndoTransfer,
  onExclude,
  onUndoExclude,
}: MemoizedTransactionRowProps) {
  const {
    isNegative,
    formattedAmount,
    formattedDate,
    suggestedCategoryName,
    currentCategoryName,
    hasSuggestion,
    postedLabel,
  } = displayValues;
  const proposalId = transaction.proposals?.[0]?.id;

  const handleRowClick = (event: React.MouseEvent) => {
    if (isSelectionMode) {
      onSelectionToggle(transaction.id, event);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (isSelectionMode && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      onSelectionToggle(transaction.id, {} as React.MouseEvent);
    }
  };

  return (
    <div
      data-testid="bank-transaction-row"
      role={isSelectionMode ? 'button' : undefined}
      tabIndex={isSelectionMode ? 0 : undefined}
      className={`
        flex items-center gap-2 px-4 py-3 border-b text-sm
        ${hasSuggestion ? 'bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/40 border-l-4 border-l-amber-500 dark:border-l-amber-600' : 'hover:bg-muted/50'}
        ${isSelected ? 'bg-primary/10 border-l-4 border-l-primary' : ''}
        ${isSelectionMode ? 'cursor-pointer' : ''}
      `}
      onClick={handleRowClick}
      onKeyDown={handleKeyDown}
      aria-pressed={isSelectionMode ? isSelected : undefined}
    >
      {/* Checkbox column (only in selection mode) */}
      {isSelectionMode && (
        <div className={COLUMN_WIDTHS.checkbox} onClick={(e) => e.stopPropagation()} role="presentation">
          <Checkbox
            checked={isSelected}
            onCheckedChange={() => onSelectionToggle(transaction.id, {} as React.MouseEvent)}
            aria-label={`Select transaction ${transaction.description}`}
          />
        </div>
      )}

      {/* Date column */}
      <div className={`${COLUMN_WIDTHS.date} font-medium`}>
        {formattedDate}
      </div>

      {/* Description column */}
      <div className={COLUMN_WIDTHS.description}>
        <div className="flex flex-col">
          <span className="font-medium truncate">{transaction.description}</span>
          {displayValues.linkedInfo && (
            <LinkedInfoSubtitle info={displayValues.linkedInfo} />
          )}
          {status === 'for_review' && displayValues.pendingOutflowMatch && (
            <div className="flex items-center gap-1.5 mt-1 text-[13px] text-muted-foreground min-w-0">
              <span className="truncate min-w-0">
                Possible match: {displayValues.pendingOutflowMatch.vendorName}
                {displayValues.pendingOutflowMatch.referenceNumber
                  ? ` — ${displayValues.pendingOutflowMatch.referenceNumber}`
                  : ''}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[12px] shrink-0"
                disabled={isConfirmingMatch}
                onClick={(event) => {
                  event.stopPropagation();
                  onConfirmMatch(transaction.id, displayValues.pendingOutflowMatch!.pendingOutflowId);
                }}
              >
                Match
              </Button>
            </div>
          )}
          <TransactionBadges
            isTransfer={transaction.is_transfer}
            isSplit={transaction.is_split}
            className="mt-1"
          />
          {displayValues.isAutoTransfer && (
            <div className="flex items-center gap-1.5 mt-1 text-[13px] text-muted-foreground">
              <span>Recorded automatically</span>
              {!transaction.is_reconciled && !isSelectionMode && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[12px] shrink-0"
                  disabled={isUndoingTransfer}
                  aria-label={`Undo the automatic transfer: ${transaction.description}`}
                  onClick={() => onUndoTransfer(transaction.id)}
                >
                  Undo
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Payee column */}
      <div className={COLUMN_WIDTHS.payee}>
        <div className="flex flex-col gap-1">
          <span className="truncate">{transaction.normalized_payee || transaction.merchant_name || '—'}</span>
          {transaction.supplier && (
            <TransactionBadges supplierName={transaction.supplier.name} />
          )}
        </div>
      </div>

      {/* Bank Account column */}
      <div className={COLUMN_WIDTHS.bankAccount}>
        <BankAccountInfo
          institutionName={transaction.connected_bank?.institution_name}
          showIcon={false}
          layout="stacked"
        />
      </div>

      {/* Amount column */}
      <div className={COLUMN_WIDTHS.amount}>
        <div className="flex items-center justify-end gap-2">
          <span className={isNegative ? "text-destructive" : "text-success"}>
            {isNegative ? '-' : '+'}{formattedAmount}
          </span>
          {transaction.is_reconciled && (
            <CheckCircle2 className="h-4 w-4 text-success" />
          )}
        </div>
      </div>

      {/* Category column (for_review status) */}
      {status === 'for_review' && (
        <div className={COLUMN_WIDTHS.category}>
          {transaction.is_categorized && currentCategoryName ? (
            <Badge
              variant="outline"
              className="bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-slate-50 border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-slate-600"
            >
              {currentCategoryName}
            </Badge>
          ) : suggestedCategoryName ? (
            <div className="flex items-center gap-2 flex-wrap">
              <Badge
                variant="outline"
                className="bg-amber-100 dark:bg-amber-900 text-amber-900 dark:text-amber-50 border-amber-400 dark:border-amber-600 hover:bg-amber-200 dark:hover:bg-amber-800"
              >
                <Sparkles className="h-3 w-3 mr-1" />
                {suggestedCategoryName}
              </Badge>
              {transaction.ai_confidence && (
                <AIConfidenceBadge
                  confidence={transaction.ai_confidence}
                  reasoning={transaction.ai_reasoning}
                />
              )}
            </div>
          ) : (
            <span className="text-muted-foreground text-sm">Uncategorized</span>
          )}
        </div>
      )}

      {/* Category column (categorized status) */}
      {status === 'categorized' && (
        <div className={COLUMN_WIDTHS.category}>
          {transaction.is_split ? (
            <Badge variant="secondary" className="bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-200">
              <Split className="h-3 w-3 mr-1" />
              Split across categories
            </Badge>
          ) : currentCategoryName ? (
            <Badge
              variant="outline"
              className="bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-slate-50 border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-slate-600"
            >
              {currentCategoryName}
            </Badge>
          ) : (
            <span className="text-muted-foreground text-sm">—</span>
          )}
          {postedLabel && (
            <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">
              <span className="sr-only">Posted by </span>{postedLabel}
            </span>
          )}
        </div>
      )}

      {/* Reason column (excluded status) */}
      {status === 'excluded' && (
        <div className={COLUMN_WIDTHS.reason}>
          <span className="text-sm text-muted-foreground">
            {transaction.excluded_reason || 'Excluded'}
          </span>
        </div>
      )}

      {/* Actions column */}
      <div className={COLUMN_WIDTHS.actions}>
        {/* Not modal: a dialog that opens from a modal menu leaves the page with no clicks. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className="h-8 w-8 p-0" aria-label="Transaction actions">
              <MoreVertical className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48 bg-background z-50">
            {status === 'for_review' && (
              <>
                {hasSuggestion && (
                  <DropdownMenuItem
                    onClick={() => onQuickAccept(transaction)}
                    disabled={isCategorizing}
                  >
                    <Check className="h-4 w-4 mr-2" />
                    Accept Suggestion
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => onOpenDetail(transaction)}>
                  <Edit className="h-4 w-4 mr-2" />
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onOpenSplit(transaction)}>
                  <Split className="h-4 w-4 mr-2" />
                  Split Transaction
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onCreateRule(transaction)}>
                  <Settings2 className="h-4 w-4 mr-2" />
                  Create Rule
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onRecordTransfer(transaction)}>
                  <ArrowLeftRight className="h-4 w-4 mr-2" />
                  Record Transfer
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onExclude(transaction)}>
                  <EyeOff className="h-4 w-4 mr-2" />
                  Exclude
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => onOpenDelete(transaction)}
                  className="text-destructive focus:text-destructive"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete
                </DropdownMenuItem>
              </>
            )}
            {status === 'categorized' && (
              <>
                <DropdownMenuItem onClick={() => onOpenDetail(transaction)}>
                  <FileText className="h-4 w-4 mr-2" />
                  View Details
                </DropdownMenuItem>
                {hasSuggestion && (
                  <DropdownMenuItem onClick={() => onQuickAccept(transaction)} disabled={isCategorizing}>
                    <Check className="h-4 w-4 mr-2" />
                    Accept Suggestion
                  </DropdownMenuItem>
                )}
                {proposalId && postedLabel && !transaction.is_transfer && (
                  <DropdownMenuItem onClick={() => onUndo(proposalId)} disabled={isCategorizing}>
                    <Undo2 className="h-4 w-4 mr-2" />
                    Undo {postedLabel === 'Rule' ? 'rule' : 'AI'} posting
                  </DropdownMenuItem>
                )}
                {!transaction.is_reconciled && (transaction.is_transfer ? (
                  <DropdownMenuItem onClick={() => onUndoTransfer(transaction.id)} disabled={isUndoingTransfer}>
                    <Undo2 className="h-4 w-4 mr-2" />
                    Undo Transfer
                  </DropdownMenuItem>
                ) : (
                  <>
                    <DropdownMenuItem onClick={() => onRecordTransfer(transaction)}>
                      <ArrowLeftRight className="h-4 w-4 mr-2" />
                      Record Transfer
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => onExclude(transaction)}>
                      <EyeOff className="h-4 w-4 mr-2" />
                      Exclude
                    </DropdownMenuItem>
                  </>
                ))}
              </>
            )}
            {status === 'excluded' && (
              <>
                <DropdownMenuItem onClick={() => onOpenDetail(transaction)}>
                  <FileText className="h-4 w-4 mr-2" />
                  View Details
                </DropdownMenuItem>
                {!isCanceledByBank(transaction) && (
                  <DropdownMenuItem onClick={() => onUndoExclude(transaction.id)}>
                    <Undo2 className="h-4 w-4 mr-2" />
                    Undo Exclude
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}, (prevProps, nextProps) => {
  // Custom comparison for optimal memoization
  // Only re-render if these specific values change
  return (
    prevProps.transaction.id === nextProps.transaction.id &&
    prevProps.transaction.is_categorized === nextProps.transaction.is_categorized &&
    prevProps.transaction.category_id === nextProps.transaction.category_id &&
    prevProps.transaction.is_reconciled === nextProps.transaction.is_reconciled &&
    prevProps.transaction.is_split === nextProps.transaction.is_split &&
    prevProps.transaction.is_transfer === nextProps.transaction.is_transfer &&
    prevProps.transaction.status === nextProps.transaction.status &&
    prevProps.transaction.stripe_status === nextProps.transaction.stripe_status &&
    prevProps.transaction.excluded_reason === nextProps.transaction.excluded_reason &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.isSelectionMode === nextProps.isSelectionMode &&
    prevProps.isCategorizing === nextProps.isCategorizing &&
    prevProps.isConfirmingMatch === nextProps.isConfirmingMatch &&
    prevProps.isUndoingTransfer === nextProps.isUndoingTransfer &&
    prevProps.status === nextProps.status &&
    // Display values are pre-computed, check by reference (parent should memoize)
    prevProps.displayValues === nextProps.displayValues
  );
});
