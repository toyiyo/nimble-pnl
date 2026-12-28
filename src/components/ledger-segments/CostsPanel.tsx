import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import type { LedgerSegment } from '@/hooks/useLedgerSegments';
import { useSegmentCosts, useSetCostSegments, type SegmentCost } from '@/hooks/useSegmentSetup';

import { kindWords, sharedLabel } from '@/lib/accounting/segmentSetup';
import { countOf } from '@/lib/salesPostingSetup';
import { formatCurrency } from '@/lib/utils';

import { PanelState } from './PanelState';
import { SavedText } from './SavedText';
import { SegmentSelect } from './SegmentSelect';
import { SEARCH_DELAY_MS, SearchList, SourceRow } from './SettingList';

const MAX_COSTS = 30;
const OUTLINE = 'h-9 px-4 rounded-lg text-[13px] font-medium';

function costDetail(cost: SegmentCost): string {
  if (cost.source === 'rule') return cost.can_edit ? 'A rule of your categories' : 'A rule of your categories. The owner or a manager can change it';
  const parts = [
    cost.money_out > 0 && `${formatCurrency(cost.money_out)} paid`,
    cost.money_in > 0 && `${formatCurrency(cost.money_in)} received`,
    `${countOf(cost.line_count, 'transaction')} in the last 12 months`,
  ];
  return parts.filter(Boolean).join(', ');
}

/** Only the costs of one brand need a choice. All other costs divide by sales. */
export function CostsPanel({ restaurantId, segments }: { restaurantId: string; segments: readonly LedgerSegment[] }) {
  const [search, setSearch] = useState('');
  const { data = [], isLoading, error, refetch } = useSegmentCosts(restaurantId, useDebouncedValue(search.trim(), SEARCH_DELAY_MS), MAX_COSTS);
  const save = useSetCostSegments(restaurantId);
  const words = kindWords(segments);
  const nameOf = (id: string | null) => segments.find((segment) => segment.id === id)?.name;
  const suggestions = data.filter((cost) => cost.suggested_segment_id !== null);

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        Example: the royalty of one {words.one}. Choose only the names that belong to one {words.one}.
        You can leave all other names. Their costs are for all {words.many}, and the report divides them by sales.
      </p>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5">
          <p className="text-[13px] text-foreground">
            {suggestions.length === 1 ? 'One name contains' : `${suggestions.length} names contain`} the name of a {words.one}. Check the {suggestions.length === 1 ? 'suggestion' : 'suggestions'} below.
          </p>
          <Button
            type="button" variant="outline" className={OUTLINE} disabled={save.isPending}
            onClick={() => save.mutate(suggestions.map((cost) => ({ cost, segmentId: cost.suggested_segment_id })))}
          >
            {suggestions.length === 1 ? 'Use the suggestion' : `Use all ${suggestions.length} suggestions`}
          </Button>
        </div>
      )}
      <SearchList search={search} onSearch={setSearch} placeholder="Search suppliers and fees" count={data.length} maxRows={MAX_COSTS}>
        <PanelState
          isLoading={isLoading} error={error} isEmpty={data.length === 0} onRetry={() => refetch()}
          emptyText={search ? 'No supplier has this name.' : 'No bank transactions in the last 12 months. You can continue.'}
        >
          <ul className="space-y-2">
            {data.map((cost) => {
              const suggested = nameOf(cost.suggested_segment_id);
              return (
                <SourceRow
                  key={`${cost.source}:${cost.source_key}`} title={cost.label}
                  detail={suggested ? `${costDetail(cost)}. Suggestion: ${suggested}` : costDetail(cost)}
                >
                  <SegmentSelect
                    segments={segments} noneLabel="No choice" allowShared={cost.source === 'payee'} ariaLabel={`Choice for ${cost.label}`}
                    value={cost.is_set ? cost.segment_id : undefined} disabled={save.isPending || !cost.can_edit}
                    onChange={(segmentId) => save.mutate([{ cost, segmentId }])}
                  />
                </SourceRow>
              );
            })}
          </ul>
        </PanelState>
      </SearchList>
      <SavedText mutation={save} />
      <p className="text-[13px] text-muted-foreground">
        A name with no choice follows its bank account. Choose &quot;{sharedLabel(segments)}&quot; for a cost that an account of one {words.one} pays for all, such as rent.
      </p>
    </div>
  );
}
