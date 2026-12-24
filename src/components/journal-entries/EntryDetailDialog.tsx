import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { FileText } from 'lucide-react';

import { errorText, isClosedMonth, OWN_ENTRY_TYPES, useReverseJournalEntry, type JournalEntry } from '@/hooks/useJournalEntries';
import { useLedgerHistory } from '@/hooks/useLedgerHistory';
import { useToast } from '@/hooks/use-toast';
import { entryTypeLabel } from '@/lib/journalEntryLabels';

import { HistoryList } from './HistoryList';
import { JournalDialogHeader } from './JournalDialogHeader';
import { LinesTable } from './LinesTable';
import { ghostButton, inputClass, labelClass } from './styles';

interface EntryDetailDialogProps {
  restaurantId: string;
  entry: JournalEntry;
  today: string;
  canEdit: boolean;
  onClose: () => void;
}

export function EntryDetailDialog({ restaurantId, entry, today, canEdit, onClose }: Readonly<EntryDetailDialogProps>) {
  const [isReversing, setIsReversing] = useState(false);
  const [reason, setReason] = useState('');
  const [closedMonthDate, setClosedMonthDate] = useState('');
  const reverse = useReverseJournalEntry();
  const history = useLedgerHistory(restaurantId, null, entry.id);
  const { toast } = useToast();

  const isActive = !entry.reversed_by_entry_id && !entry.reverses_entry_id;
  const canReverse = canEdit && isActive && OWN_ENTRY_TYPES.includes(entry.reference_type ?? '');
  const isPair = entry.entry_kind === 'adjusting';
  const needsDate = isClosedMonth(reverse.error);

  const submit = () =>
    reverse.mutate({ entryId: entry.id, reason: reason.trim(), closedMonthDate: closedMonthDate || undefined }, {
      onSuccess: () => {
        toast({ title: isPair ? 'The two entries are reversed' : 'Entry reversed' });
        onClose();
      },
      onError: (error) => {
        if (isClosedMonth(error) && !closedMonthDate) setClosedMonthDate(today);
      },
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !reverse.isPending && onClose()}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40">
        <JournalDialogHeader icon={FileText} title={entry.description} description={`${entry.entry_number} · ${entry.entry_date} · ${entryTypeLabel(entry.reference_type)}`} />
        <div className="px-6 py-5 space-y-5">
          <LinesTable
            lines={entry.lines.map((line) => ({
              id: line.id,
              account: line.account ? `${line.account.account_code} ${line.account.account_name}` : 'Unknown account',
              debit: Number(line.debit_amount), credit: Number(line.credit_amount), note: line.description,
            }))}
          />

          {canReverse && !isReversing && (
            <Button variant="outline" size="sm" onClick={() => setIsReversing(true)}>Reverse this entry</Button>
          )}
          {!canReverse && isActive && canEdit && (
            <p className="text-[13px] text-muted-foreground">Change this entry on the page that made it.</p>
          )}
          {isReversing && (
            <form
              className="p-4 rounded-xl border border-border/40 bg-muted/30 space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (reason.trim() && !reverse.isPending) submit();
              }}
            >
              <p className="text-[13px] text-muted-foreground">
                {isPair
                  ? 'This entry is one half of a pair. The two halves reverse together.'
                  : 'The books keep this entry and add an opposite entry. The two net to zero.'}
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="reverse-reason" className={labelClass}>Reason</Label>
                <Input id="reverse-reason" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} className={inputClass} />
              </div>
              {(needsDate || closedMonthDate) && (
                <div className="space-y-1.5">
                  <Label htmlFor="reverse-date" className={labelClass}>Date in an open month</Label>
                  <Input id="reverse-date" type="date" value={closedMonthDate} onChange={(event) => setClosedMonthDate(event.target.value)} className={inputClass} />
                </div>
              )}
              {reverse.error && <p role="alert" className="text-[13px] text-destructive">{errorText(reverse.error)}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" className={ghostButton} onClick={() => setIsReversing(false)} disabled={reverse.isPending}>Cancel</Button>
                <Button type="submit" variant="destructive" size="sm" disabled={!reason.trim() || reverse.isPending}>
                  {reverse.isPending ? 'Reversing…' : 'Reverse'}
                </Button>
              </div>
            </form>
          )}

          <section className="space-y-2" aria-label="History of this entry">
            <h3 className="text-[13px] font-semibold text-foreground">History</h3>
            {history.isLoading && <p className="text-[13px] text-muted-foreground">Loading…</p>}
            {history.error && <p role="alert" className="text-[13px] text-destructive">{errorText(history.error)}</p>}
            {history.data && <HistoryList rows={history.data.rows} />}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
