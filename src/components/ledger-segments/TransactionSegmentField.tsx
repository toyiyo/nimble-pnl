import { Label } from '@/components/ui/label';

import {
  SEGMENT_KIND_LABELS, segmentKind, useLedgerSegments, useSetTransactionSegment, useTransactionSegments,
} from '@/hooks/useLedgerSegments';
import { usePermissions } from '@/hooks/usePermissions';

import { SegmentSelect } from './SegmentSelect';

interface TransactionSegmentFieldProps {
  restaurantId: string | undefined;
  transactionId: string;
}

/**
 * The brand of a posted bank transaction. It saves at once, apart from the
 * category. It shows nothing for a restaurant with no brands.
 */
export function TransactionSegmentField({ restaurantId, transactionId }: TransactionSegmentFieldProps) {
  const { hasCapability } = usePermissions();
  const { data: segments = [] } = useLedgerSegments(restaurantId);
  const { data: lines = [], error } = useTransactionSegments(restaurantId, transactionId, segments.length > 0);
  const setSegment = useSetTransactionSegment(transactionId);

  if (segments.length === 0 || (lines.length === 0 && !error)) return null;
  const label = SEGMENT_KIND_LABELS[segmentKind(segments)].one;
  const problem = setSegment.error ?? error;

  return (
    <section className="space-y-2" aria-label={label}>
      {lines.map((line) => {
        const id = `transaction-segment-${line.account_id}-${line.segment_id ?? 'shared'}`;
        return (
          <div key={id} className="space-y-1.5">
            <Label htmlFor={id}>{lines.length > 1 ? `${label}: ${line.account_name}` : label}</Label>
            <SegmentSelect
              id={id}
              segments={segments}
              ariaLabel={`${label} of ${line.account_name}`}
              noneLabel={line.is_user_choice ? 'Automatic' : `Automatic (${line.segment_name ?? 'Shared'})`}
              value={line.is_user_choice ? line.segment_id : undefined}
              disabled={setSegment.isPending || !hasCapability('edit:transactions')}
              // One line: the choice also applies after a change of the category.
              onChange={(segmentId) => setSegment.mutate({ accountId: lines.length > 1 ? line.account_id : null, segmentId })}
            />
          </div>
        );
      })}
      {problem && <p role="alert" className="text-[13px] text-destructive">{problem.message}</p>}
    </section>
  );
}
