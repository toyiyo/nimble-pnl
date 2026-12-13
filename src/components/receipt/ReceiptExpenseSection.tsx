import { Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableAccountSelector } from '@/components/banking/SearchableAccountSelector';

import { Loader2 } from 'lucide-react';

import type { ReceiptExpenseDraft, ReceiptExpenseErrors } from '@/lib/receiptExpense';

import { EXPENSE_CATEGORY_ACCOUNT_TYPES, isPaymentMethod } from '@/types/pending-outflows';
import { formatCurrency } from '@/lib/utils';

export type ReceiptExpenseSectionMode = 'hidden' | 'linked' | 'before-import' | 'after-import';

export interface ReceiptExpenseSectionProps {
  mode: ReceiptExpenseSectionMode;
  /** The checkbox state in `before-import` mode; the fields are open in `after-import` mode. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: ReceiptExpenseDraft;
  onDraftChange: (patch: Partial<ReceiptExpenseDraft>) => void;
  errors: ReceiptExpenseErrors;
  formError?: string | null;
  vendorName: string | null | undefined;
  purchaseDate: string | null | undefined;
  linkedAmount?: number | null;
  showCogsWarning: boolean;
  isBusy: boolean;
  onSave: () => void;
}

const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const INPUT_CLASS =
  'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';
const ERROR_CLASS = 'text-[12px] text-destructive';
const PRIMARY_BUTTON_CLASS =
  'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';
const AMOUNT_ID = 'receipt-expense-amount';
const AMOUNT_ERROR_ID = 'receipt-expense-amount-error';
/** The vendor and date controls are in the parent. It links them to these error IDs. */
export const VENDOR_ERROR_ID = 'receipt-expense-vendor-error';
export const DATE_ERROR_ID = 'receipt-expense-date-error';

function formatPurchaseDate(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = parseISO(value);
  return Number.isNaN(parsed.getTime()) ? value : format(parsed, 'MMM d, yyyy');
}

function PendingLabel({ text }: Readonly<{ text: string }>) {
  return (
    <>
      <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
      {text}
    </>
  );
}

function ExpenseFields({
  draft,
  onDraftChange,
  errors,
  vendorName,
  purchaseDate,
  showCogsWarning,
  isBusy,
}: Readonly<
  Pick<
    ReceiptExpenseSectionProps,
    'draft' | 'onDraftChange' | 'errors' | 'vendorName' | 'purchaseDate' | 'showCogsWarning' | 'isBusy'
  >
>) {
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="text-[13px] text-muted-foreground">
          Vendor: {vendorName?.trim() || '—'} · Date: {formatPurchaseDate(purchaseDate)} (change above)
        </p>
        {errors.vendor && (
          <p id={VENDOR_ERROR_ID} role="alert" className={ERROR_CLASS}>
            {errors.vendor}
          </p>
        )}
        {errors.date && (
          <p id={DATE_ERROR_ID} role="alert" className={ERROR_CLASS}>
            {errors.date}
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor={AMOUNT_ID} className={LABEL_CLASS}>
            Amount
          </Label>
          <Input
            id={AMOUNT_ID}
            type="text"
            inputMode="decimal"
            value={draft.amount}
            onChange={(e) => onDraftChange({ amount: e.target.value })}
            disabled={isBusy}
            aria-invalid={errors.amount ? true : undefined}
            aria-describedby={errors.amount ? AMOUNT_ERROR_ID : undefined}
            className={INPUT_CLASS}
          />
          {errors.amount && (
            <p id={AMOUNT_ERROR_ID} className={ERROR_CLASS}>
              {errors.amount}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="receipt-expense-category" className={LABEL_CLASS}>
            Category
          </Label>
          <SearchableAccountSelector
            triggerId="receipt-expense-category"
            value={draft.categoryId ?? undefined}
            onValueChange={(value) => onDraftChange({ categoryId: value })}
            filterByTypes={EXPENSE_CATEGORY_ACCOUNT_TYPES}
            placeholder="Select category"
            disabled={isBusy}
            triggerClassName={INPUT_CLASS}
          />
          {showCogsWarning && (
            <p className="text-[12px] text-muted-foreground">
              No food cost account. Pick a category or leave blank.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="receipt-expense-payment-method" className={LABEL_CLASS}>
            Payment method
          </Label>
          <Select
            value={draft.paymentMethod}
            onValueChange={(value) => {
              if (isPaymentMethod(value)) onDraftChange({ paymentMethod: value });
            }}
            disabled={isBusy}
          >
            <SelectTrigger id="receipt-expense-payment-method" className={INPUT_CLASS}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="check">Check</SelectItem>
              <SelectItem value="ach">ACH</SelectItem>
              <SelectItem value="other">Other</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-[12px] text-muted-foreground">
            Card purchase? Match it when the bank charge arrives.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="receipt-expense-reference" className={LABEL_CLASS}>
            Invoice #
          </Label>
          <Input
            id="receipt-expense-reference"
            type="text"
            value={draft.referenceNumber}
            onChange={(e) => onDraftChange({ referenceNumber: e.target.value })}
            disabled={isBusy}
            className={INPUT_CLASS}
          />
        </div>
      </div>
    </div>
  );
}

/** Presentational section that adds a receipt to expenses. The parent owns all state. */
export function ReceiptExpenseSection(props: Readonly<ReceiptExpenseSectionProps>) {
  const { mode, open, onOpenChange, formError, linkedAmount, isBusy, onSave } = props;

  if (mode === 'hidden') return null;

  if (mode === 'linked') {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-border/40 bg-muted/30 px-4 py-3">
        <p className="text-[14px] font-medium text-foreground">
          Added to expenses · {formatCurrency(linkedAmount ?? 0)}
        </p>
        <Link to="/expenses" className="rounded-sm text-[13px] font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border">
          View in Expenses
        </Link>
      </div>
    );
  }

  return (
    <section
      id="receipt-expense-section"
      aria-labelledby="receipt-expense-heading"
      className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 id="receipt-expense-heading" className="text-[13px] font-semibold text-foreground">
          Expense
        </h3>
      </div>
      <div className="p-4 space-y-4">
        {mode === 'before-import' && (
          <div className="flex items-center gap-2">
            <Checkbox
              id="receipt-add-expense"
              checked={open}
              onCheckedChange={(checked) => onOpenChange(checked === true)}
              disabled={isBusy}
            />
            <Label htmlFor="receipt-add-expense" className="text-[14px] font-medium text-foreground">
              Also add as expense
            </Label>
          </div>
        )}

        {mode === 'after-import' && !open && (
          <Button
            type="button"
            onClick={() => onOpenChange(true)}
            disabled={isBusy}
            className={PRIMARY_BUTTON_CLASS}
          >
            {isBusy ? <PendingLabel text="Saving…" /> : 'Add as expense'}
          </Button>
        )}

        {open && <ExpenseFields {...props} />}

        {mode === 'after-import' && open && (
          <div className="space-y-2">
            {formError && (
              <p role="alert" className={ERROR_CLASS}>
                {formError}
              </p>
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                onClick={onSave}
                disabled={isBusy}
                className={PRIMARY_BUTTON_CLASS}
              >
                {isBusy ? <PendingLabel text="Saving…" /> : 'Save expense'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
