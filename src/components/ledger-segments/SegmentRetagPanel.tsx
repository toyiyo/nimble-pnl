import { Button } from '@/components/ui/button';

import { useToast } from '@/hooks/use-toast';
import { useRetag, useRetagPreview } from '@/hooks/useLedgerSegments';

import { PanelState } from './PanelState';

const entries = (count: number) => `${count} ${count === 1 ? 'entry' : 'entries'}`;

interface SegmentRetagPanelProps {
  restaurantId: string;
  /** YYYY-MM-DD */
  start: string;
  end: string;
}

export function SegmentRetagPanel({ restaurantId, start, end }: SegmentRetagPanelProps) {
  const { toast } = useToast();
  const { data: preview, isLoading, isFetching, error } = useRetagPreview(restaurantId, start, end);
  const retag = useRetag(restaurantId, start, end);
  const count = preview?.to_change ?? 0;

  const run = () => retag.mutate(undefined, {
    onSuccess: (changed) => toast({ title: `${entries(changed)} changed` }),
  });

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        New settings apply to new entries. This step applies them to the bank entries from {start} to {end}.
        It reverses each entry and posts it again. The account totals do not change, and your own choices stay.
      </p>
      <PanelState isLoading={isLoading} error={error} isEmpty={!preview} emptyText="">
        <dl className="grid grid-cols-3 gap-3 rounded-xl border border-border/40 bg-muted/30 p-4">
          {[['Entries to change', count], ['In a closed month', preview?.closed ?? 0], ['Cannot change', preview?.blocked ?? 0]].map(([name, value]) => (
            <div key={name}>
              <dt className="text-[13px] text-muted-foreground">{name}</dt>
              <dd className="text-[17px] font-semibold text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        {(preview?.blocked ?? 0) > 0 && (
          <p className="text-[13px] text-muted-foreground">
            To change these entries, open each transaction and save its category again.
          </p>
        )}
        <Button
          onClick={run}
          disabled={count === 0 || retag.isPending || isFetching}
          aria-busy={retag.isPending}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          {retag.isPending ? 'The change runs…' : `Change ${entries(count)}`}
        </Button>
      </PanelState>
    </div>
  );
}
