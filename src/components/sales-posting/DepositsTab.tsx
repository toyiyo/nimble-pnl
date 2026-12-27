import { Link } from 'react-router-dom';

import { HELP_TEXT, OUTLINE_BUTTON } from '@/components/sales-posting/styles';
import { Button } from '@/components/ui/button';
import type { useCardDepositsToCheck, useDepositsCategorizedAsSales } from '@/hooks/useSalesPosting';
import { formatDateOnly } from '@/lib/dateOnly';
import { isBeforeStartDeposit } from '@/lib/salesPostingSetup';
import { DEPOSIT_STATUS_LABELS, depositReasonLabel } from '@/lib/salesPostingUi';
import { formatCurrency } from '@/lib/utils';

type DepositRow = NonNullable<ReturnType<typeof useDepositsCategorizedAsSales>['data']>[number];
type CheckRow = NonNullable<ReturnType<typeof useCardDepositsToCheck>['data']>[number];

const ROW_CLASS =
  'flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-border/40 bg-background';

interface DepositsTabProps {
  deposits: DepositRow[];
  toCheck: CheckRow[];
  canEdit: boolean;
  isPosting: boolean;
  onPost: (transactionIds: string[]) => void;
  onConfirmMatch: (transactionId: string) => void;
}

/** The lists stop at 90 rows. Tell the person when more rows exist. */
function MoreRows({ rows }: Readonly<{ rows: { total_count: number }[] }>) {
  const total = rows[0]?.total_count ?? 0;
  if (total <= rows.length) return null;
  return (
    <p role="status" className={HELP_TEXT}>
      This list shows the newest {rows.length} of {total} deposits.
    </p>
  );
}

function amountsOf(row: CheckRow): string | null {
  if (row.before_start_amount && row.before_start_amount < 0) {
    return `${formatCurrency(-row.before_start_amount)} of refunds is from before the start date`;
  }
  if (row.before_start_amount) return `${formatCurrency(row.before_start_amount)} is for days before the start date`;
  if (row.expected_amount === null) return null;
  const expected = `Card sales now: ${formatCurrency(row.expected_amount)}`;
  return row.posted_amount === null ? expected : `Posted: ${formatCurrency(row.posted_amount)}. ${expected}`;
}

type DepositsToCheckProps = Pick<DepositsTabProps, 'canEdit' | 'isPosting' | 'onPost' | 'onConfirmMatch'> & { rows: CheckRow[] };

type CheckActionProps = Pick<DepositsTabProps, 'isPosting' | 'onPost' | 'onConfirmMatch'> & { row: CheckRow };

/** The database gives one action for each row, so each deposit that waits has a next step. */
function CheckAction({ row, isPosting, onPost, onConfirmMatch }: Readonly<CheckActionProps>) {
  const name = `${row.description} of ${row.entry_day}`;
  if (row.action === 'post') {
    return (
      <Button
        variant="outline"
        className={OUTLINE_BUTTON}
        disabled={isPosting}
        onClick={() => onPost([row.bank_transaction_id])}
        aria-label={`Post ${name} as a card payout`}
      >
        Use as card payout
      </Button>
    );
  }
  if (row.action === 'confirm') {
    return (
      <Button
        variant="outline"
        className={OUTLINE_BUTTON}
        disabled={isPosting}
        onClick={() => onConfirmMatch(row.bank_transaction_id)}
        aria-label={`Confirm the match of ${name}`}
      >
        Confirm match
      </Button>
    );
  }
  return (
    <Button asChild variant="outline" className={OUTLINE_BUTTON}>
      <Link to="/banking" aria-label={`Open ${name} on the Banks page`}>Open Banks page</Link>
    </Button>
  );
}

function DepositsToCheck({ rows, canEdit, isPosting, onPost, onConfirmMatch }: Readonly<DepositsToCheckProps>) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="deposits-to-check" className="space-y-2">
      <h2 id="deposits-to-check" className="text-[17px] font-semibold text-foreground">Card deposits to check</h2>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.bank_transaction_id} className={ROW_CLASS}>
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-foreground truncate">{row.description}</p>
              <p className={HELP_TEXT}>
                {formatDateOnly(row.entry_day, 'MMM d, yyyy')} · {depositReasonLabel(row.reason, row.detail)}
              </p>
              {amountsOf(row) && <p className={HELP_TEXT}>{amountsOf(row)}</p>}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-[14px] font-medium text-foreground">{formatCurrency(row.amount)}</span>
              {canEdit && (
                <CheckAction row={row} isPosting={isPosting} onPost={onPost} onConfirmMatch={onConfirmMatch} />
              )}
            </div>
          </li>
        ))}
      </ul>
      <MoreRows rows={rows} />
    </section>
  );
}

export function DepositsTab({ deposits, toCheck, canEdit, isPosting, onPost, onConfirmMatch }: Readonly<DepositsTabProps>) {
  const toCheckList = (
    <DepositsToCheck
      rows={toCheck}
      canEdit={canEdit}
      isPosting={isPosting}
      onPost={onPost}
      onConfirmMatch={onConfirmMatch}
    />
  );

  if (deposits.length === 0) {
    if (toCheck.length > 0) return toCheckList;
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
      {toCheckList}
      <p className={HELP_TEXT}>
        These deposits are in a sales account, and the register already posted the same sales. Each one counts two times
        until you change it.{' '}
        {deposits.some(isBeforeStartDeposit) && 'A deposit that pays for days before the start date is correct. Do not change it. '}
        For a card deposit, open{' '}
        <Link to="/banking/deposit-match" className="underline text-foreground">Deposit Match</Link> to match it to its day.
      </p>
      <ul className="space-y-2">
        {deposits.map((row) => (
          <li
            key={row.row_key}
            className={ROW_CLASS}
          >
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-foreground truncate">{row.description}</p>
              <p className={HELP_TEXT}>
                {formatDateOnly(row.entry_day, 'MMM d, yyyy')} · {row.account_name} · {DEPOSIT_STATUS_LABELS[row.match_status] ?? row.match_status}
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-[14px] font-medium text-foreground">{formatCurrency(row.amount)}</span>
              {canEdit && row.match_status === 'ready' && (
                <Button
                  variant="outline"
                  className={OUTLINE_BUTTON}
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
      <MoreRows rows={deposits} />
    </div>
  );
}
