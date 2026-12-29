import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import type { LedgerSegment } from '@/hooks/useLedgerSegments';
import { useSegmentBankAccounts, useSetBankAccountSegment } from '@/hooks/useSegmentSetup';

import { kindWords } from '@/lib/accounting/segmentSetup';
import { countOf } from '@/lib/salesPostingSetup';

import { PanelState } from './PanelState';
import { SavedText } from './SavedText';
import { SegmentSelect } from './SegmentSelect';
import { SourceRow } from './SettingList';

const ALL_MONEY = 'all';
const MONEY_IN = 'in';

/** One name can pay two brands into two accounts, for example a delivery partner. The account then tells the brand. */
export function BankAccountsPanel({ restaurantId, segments }: { restaurantId: string; segments: readonly LedgerSegment[] }) {
  const { data = [], isLoading, error, refetch } = useSegmentBankAccounts(restaurantId);
  const setAccount = useSetBankAccountSegment(restaurantId);
  const words = kindWords(segments);
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        Example: a delivery partner pays each {words.one} into its own account. The account then tells the report who the money is for.
      </p>
      <PanelState
        isLoading={isLoading} error={error} isEmpty={data.length === 0} onRetry={() => refetch()}
        emptyText="No bank account has transactions in the last 12 months."
      >
        <ul className="space-y-2">
          {data.map((account) => (
            <SourceRow
              key={account.connected_bank_id} title={account.label} stacked={account.is_set}
              detail={`${countOf(account.line_count, 'transaction')} in the last 12 months${account.is_connected ? '' : '. Not connected now'}`}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <SegmentSelect
                  segments={segments} noneLabel="No choice" allowShared={false} ariaLabel={`Who uses ${account.label}`}
                  value={account.is_set ? account.segment_id : undefined} disabled={setAccount.isPending}
                  onChange={(segmentId) => setAccount.mutate({
                    bankId: account.connected_bank_id, segmentId: segmentId ?? undefined, moneyInOnly: account.money_in_only,
                  })}
                />
                {account.is_set && account.segment_id && (
                  <Select
                    value={account.money_in_only ? MONEY_IN : ALL_MONEY} disabled={setAccount.isPending}
                    onValueChange={(value) => setAccount.mutate({
                      bankId: account.connected_bank_id, segmentId: account.segment_id!, moneyInOnly: value === MONEY_IN,
                    })}
                  >
                    <SelectTrigger
                      aria-label={`Which money of ${account.label}`}
                      className="h-9 w-full text-left text-[13px] bg-muted/30 border-border/40 rounded-lg sm:flex-1"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_MONEY}>All money in and out</SelectItem>
                      <SelectItem value={MONEY_IN}>Only the money that comes in</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>
            </SourceRow>
          ))}
        </ul>
      </PanelState>
      <SavedText mutation={setAccount} />
      <p className="text-[13px] text-muted-foreground">
        Leave an account that more than one {words.one} uses. Does an account of one {words.one} also pay costs for all {words.many}, such as rent? Choose &quot;Only the money that comes in&quot;.
      </p>
    </div>
  );
}
