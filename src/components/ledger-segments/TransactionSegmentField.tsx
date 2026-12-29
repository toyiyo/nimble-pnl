import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

import {
  SEGMENT_KIND_LABELS, segmentKind, useLedgerSegments, useSetTransactionSegment, useTransactionSegments,
} from '@/hooks/useLedgerSegments';
import { usePermissions } from '@/hooks/usePermissions';

import { sharedLabel } from '@/lib/accounting/segmentSetup';

import { SegmentSelect } from './SegmentSelect';

interface TransactionSegmentFieldProps {
  restaurantId: string | undefined;
  transactionId: string;
  isSplit: boolean;
}

/**
 * The brand of a posted bank transaction. It saves at once, apart from the
 * category. It shows nothing for a restaurant with no brands. The split screen
 * sets the brand of each split line, because two lines can use one account.
 */
export function TransactionSegmentField({ restaurantId, transactionId, isSplit }: TransactionSegmentFieldProps) {
  const { hasCapability } = usePermissions();
  const { data: segments = [], error: segmentsError } = useLedgerSegments(restaurantId);
  const { data: lines = [], error: linesError, isLoading } = useTransactionSegments(restaurantId, transactionId, segments.length > 0);
  const setSegment = useSetTransactionSegment(transactionId);

  const problem = setSegment.error ?? segmentsError ?? linesError;
  if (isLoading) return <Skeleton className="h-14 w-44 rounded-lg" role="status" aria-label="Loading" />;
  if (lines.length === 0 && !problem) return null;
  const label = SEGMENT_KIND_LABELS[segmentKind(segments)].one;

  return (
    <section className="space-y-2" aria-label={label}>
      {isSplit && lines.length > 0 && (
        <>
          <p className="text-[14px] font-medium text-foreground">{label}</p>
          <ul className="space-y-1 text-[13px] text-muted-foreground">
            {lines.map((line) => (
              <li key={`${line.account_id}-${line.segment_id ?? 'shared'}`}>{line.account_name}: {line.segment_name ?? sharedLabel(segments)}</li>
            ))}
          </ul>
          <p className="text-[13px] text-muted-foreground">Change it on the split screen.</p>
          {lines.some((line) => line.is_user_choice) && (
            <Button
              variant="outline" className="h-9 px-4 rounded-lg text-[13px] font-medium"
              disabled={setSegment.isPending || !hasCapability('edit:transactions')}
              onClick={() => setSegment.mutate({ accountId: null, segmentId: undefined })}
            >
              Delete the choice from before the split
            </Button>
          )}
        </>
      )}
      {!isSplit && lines.map((line) => {
        const id = `transaction-segment-${line.account_id}`;
        return (
          <div key={id} className="space-y-1.5">
            <Label htmlFor={id}>{lines.length > 1 ? `${label}: ${line.account_name}` : label}</Label>
            <SegmentSelect
              id={id}
              segments={segments}
              ariaLabel={`${label} of ${line.account_name}`}
              noneLabel={line.is_user_choice ? 'Automatic' : `Automatic (${line.segment_name ?? sharedLabel(segments)})`}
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
