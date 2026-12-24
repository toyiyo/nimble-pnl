import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import type { useDepositsCategorizedAsSales } from '@/hooks/useSalesPosting';
import { DEPOSIT_STATUS_LABELS } from '@/lib/salesPostingUi';
import { formatCurrency } from '@/lib/utils';

type DepositRow = NonNullable<ReturnType<typeof useDepositsCategorizedAsSales>['data']>[number];

interface DepositsTabProps {
  deposits: DepositRow[];
  canEdit: boolean;
  isPosting: boolean;
  onPost: (transactionIds: string[]) => void;
}

export function DepositsTab({ deposits, canEdit, isPosting, onPost }: Readonly<DepositsTabProps>) {
  if (deposits.length === 0) {
    return (
      <div className="rounded-xl border border-border/40 bg-muted/30 p-8 text-center">
        <p className="text-[14px] font-medium text-foreground">No deposit counts as sales.</p>
        <p className="text-[13px] text-muted-foreground mt-1">
          Your sales come from the register from the start date.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        These deposits are in a sales account, and the register already posted the same sales. Each one counts two times
        until you change it. For a card deposit, open{' '}
        <Link to="/banking/deposit-match" className="underline text-foreground">Deposit Match</Link> to match it to its day.
      </p>
      <ul className="space-y-2">
        {deposits.map((row, index) => (
          <li
            // A split deposit has one row for each sales account.
            key={`${row.bank_transaction_id}-${row.account_id}-${index}`}
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-border/40 bg-background"
          >
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-foreground truncate">{row.description}</p>
              <p className="text-[13px] text-muted-foreground">
                {row.entry_day} · {row.account_name} · {DEPOSIT_STATUS_LABELS[row.match_status] ?? row.match_status}
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-[14px] font-medium text-foreground">{formatCurrency(row.amount)}</span>
              {canEdit && row.match_status === 'ready' && (
                <Button
                  variant="outline"
                  className="h-9 px-4 rounded-lg text-[13px] font-medium"
                  disabled={isPosting}
                  onClick={() => onPost([row.bank_transaction_id])}
                  aria-label={`Match ${row.description} of ${row.entry_day} to card sales`}
                >
                  Use as card payout
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
