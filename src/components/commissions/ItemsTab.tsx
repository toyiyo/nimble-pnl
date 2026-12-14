import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';

import { AlertTriangle, Plus } from 'lucide-react';

import { useCommissionPreview } from '@/hooks/useCommissions';

import type { CommissionLine, CommissionRule } from '@/hooks/useCommissions';

import { formatDateOnly } from '@/lib/dateOnly';
import {
  buildItemRuleRows,
  formatRuleRate,
  recentSalesPreviewRules,
  recentSalesRange,
  type ItemRuleRow,
  type RuleDialogTarget,
} from '@/lib/commissions/itemRules';

import { LoadErrorRetry } from './LoadErrorRetry';
import { RuleDialog } from './RuleDialog';

interface ItemsTabProps {
  restaurantId: string | undefined;
  /** All rule versions. The page loads them. */
  rules: readonly CommissionRule[];
  /** The lines of the page period. `undefined` while they load. */
  periodLines: readonly CommissionLine[] | undefined;
  /** The restaurant business date of today. */
  today: string;
  canEdit: boolean;
}

function startText(row: ItemRuleRow, today: string): string {
  const date = formatDateOnly(row.effectiveFrom, 'MMM d, yyyy');
  return row.effectiveFrom > today ? `Starts ${date}` : `Since ${date}`;
}

function soldText(sold: number | null): string {
  return sold === null ? '… sold this period' : `${sold} sold this period`;
}

/** The Items tab (D9): one row for each item with a current rule. */
export function ItemsTab({ restaurantId, rules, periodLines, today, canEdit }: Readonly<ItemsTabProps>) {
  const [target, setTarget] = useState<RuleDialogTarget | null>(null);
  const recent = useMemo(() => recentSalesRange(today), [today]);
  // The 30-day sold count uses the rules with no date limit (D3 preview). So
  // a rule that starts today or later still sees the sales before its start.
  const recentRules = useMemo(
    () => recentSalesPreviewRules(buildItemRuleRows(rules, today, undefined, undefined)),
    [rules, today],
  );
  const recentQuery = useCommissionPreview(restaurantId, recent.start, recent.end, recentRules);

  const rows = useMemo(
    () => buildItemRuleRows(rules, today, periodLines, recentQuery.data?.lines),
    [rules, today, periodLines, recentQuery.data],
  );
  const ruleKeys = useMemo(() => new Set(rows.map((row) => row.itemKey)), [rows]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">Items that pay a commission.</p>
        {canEdit && (
          <Button
            type="button"
            onClick={() => setTarget({ mode: 'add' })}
            className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
          >
            <Plus className="h-4 w-4 mr-1.5" aria-hidden="true" />
            Add item
          </Button>
        )}
      </div>

      {recentQuery.error && (
        <LoadErrorRetry
          message="The 30-day sales check could not load."
          onRetry={() => void recentQuery.refetch()}
        />
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-border/40 bg-muted/30 p-6">
          <p className="text-[14px] text-foreground">No items pay a commission now.</p>
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Commission items">
          {rows.map((row) => (
            <li
              key={row.itemKey}
              className="flex flex-col gap-3 p-4 rounded-xl border border-border/40 bg-background sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-1">
                <p className="text-[14px] font-medium text-foreground">{row.itemName}</p>
                <p className="text-[13px] text-muted-foreground">
                  {formatRuleRate(row.rateType, row.rate)} · {startText(row, today)} ·{' '}
                  <span className="tabular-nums">{soldText(row.soldThisPeriod)}</span>
                </p>
                {row.noRecentSales && (
                  <p className="flex items-center gap-1.5 text-[13px] text-foreground">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warning-strong" aria-hidden="true" />
                    No sales in 30 days. Check the item name in your POS.
                  </p>
                )}
              </div>
              {canEdit && (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setTarget({ mode: 'change', row })}
                    aria-label={`Change rate for ${row.itemName}`}
                    className="h-9 px-3 rounded-lg text-[13px] font-medium border-border/40"
                  >
                    Change rate
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setTarget({ mode: 'stop', row })}
                    aria-label={`Stop paying for ${row.itemName}`}
                    className="h-9 px-3 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
                  >
                    Stop paying
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {target && (
        <RuleDialog
          restaurantId={restaurantId}
          target={target}
          today={today}
          since={recent.start}
          canEdit={canEdit}
          ruleKeys={ruleKeys}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  );
}
