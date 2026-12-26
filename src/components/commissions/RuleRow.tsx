import { memo, useId } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { X } from 'lucide-react';

import { RATE_TYPE_LABELS, type EditableRateType, type SetupRuleRow } from '@/lib/commissions/ruleValidation';

interface RuleRowProps {
  row: SetupRuleRow;
  /** The count sold in the search window. `null` hides the count. */
  soldCount: number | null;
  /** The validation error. It shows only when `showError` is true. */
  error: string | null;
  showError: boolean;
  onChange: (row: SetupRuleRow) => void;
  onBlur: (itemName: string) => void;
  onRemove: (itemName: string) => void;
}

/** One picked item in setup step 1: the type, the rate and a remove button (D9). */
export const RuleRow = memo(function RuleRow({
  row,
  soldCount,
  error,
  showError,
  onChange,
  onBlur,
  onRemove,
}: Readonly<RuleRowProps>) {
  // useId keeps the ids unique. Two item names can differ only in punctuation.
  const baseId = `rule-${useId()}`;
  const typeId = `${baseId}-type`;
  const rateId = `${baseId}-rate`;
  const errorId = `${baseId}-error`;
  const visibleError = showError ? error : null;
  const isFlat = row.rate_type === 'flat';

  return (
    <div className="rounded-xl border border-border/40 bg-background p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[14px] font-medium text-foreground">
          {row.item_name}
          {soldCount !== null && (
            <span className="text-[13px] font-normal text-muted-foreground"> · {soldCount} sold in 30 days</span>
          )}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onRemove(row.item_name)}
          aria-label={`Remove ${row.item_name}`}
          className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={typeId} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
            Type
            <span className="sr-only">, rate type for {row.item_name}</span>
          </Label>
          <Select
            value={row.rate_type}
            onValueChange={(value) => onChange({ ...row, rate_type: value as EditableRateType })}
          >
            <SelectTrigger id={typeId} className="h-10 w-[150px] text-[14px] bg-muted/30 border-border/40 rounded-lg">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="flat">{RATE_TYPE_LABELS.flat}</SelectItem>
              <SelectItem value="percent">{RATE_TYPE_LABELS.percent}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={rateId} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
            {isFlat ? 'Amount' : 'Percent'}
            <span className="sr-only">, rate for {row.item_name}</span>
          </Label>
          <div className="relative w-[140px]">
            {isFlat && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[14px] text-muted-foreground"
              >
                $
              </span>
            )}
            <Input
              id={rateId}
              inputMode="decimal"
              autoComplete="off"
              value={row.rate}
              onChange={(e) => onChange({ ...row, rate: e.target.value })}
              onBlur={() => onBlur(row.item_name)}
              aria-invalid={visibleError ? true : undefined}
              aria-describedby={visibleError ? errorId : undefined}
              className={`h-10 text-[14px] tabular-nums bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border ${
                isFlat ? 'pl-7' : 'pr-8'
              }`}
            />
            {!isFlat && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[14px] text-muted-foreground"
              >
                %
              </span>
            )}
          </div>
          {visibleError && (
            <p id={errorId} className="text-[13px] text-destructive">
              {visibleError}
            </p>
          )}
        </div>
      </div>
    </div>
  );
});
