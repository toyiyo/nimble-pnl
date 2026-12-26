import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

import { BookOpen } from 'lucide-react';

import { errorText, useCreateJournalEntry } from '@/hooks/useJournalEntries';
import { useToast } from '@/hooks/use-toast';
import { checkDraft, newDraftLine, toPostLines } from '@/lib/journalEntryDraft';

import { JournalDialogHeader } from './JournalDialogHeader';
import { JournalLinesEditor } from './JournalLinesEditor';
import { ghostButton, inputClass, labelClass, primaryButton } from './styles';

interface NewEntryDialogProps {
  restaurantId: string;
  today: string;
  onClose: () => void;
}

/** Mount one dialog for each draft, so each draft has its own request id. */
export function NewEntryDialog({ restaurantId, today, onClose }: Readonly<NewEntryDialogProps>) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today);
  const [memo, setMemo] = useState('');
  const [autoReverse, setAutoReverse] = useState(false);
  const [isAdjusting, setIsAdjusting] = useState(false);
  const [lines, setLines] = useState(() => [newDraftLine(), newDraftLine()]);
  const create = useCreateJournalEntry(restaurantId);
  const { toast } = useToast();

  const problems = checkDraft({ date, memo, lines });

  const save = () =>
    create.mutate({ requestId, date, memo: memo.trim(), lines: toPostLines(lines), autoReverse, isAdjusting }, {
      onSuccess: (result) => {
        toast({
          title: result.status === 'duplicate' ? 'This entry was already posted' : 'Entry posted',
          description: result.auto_reversal_date ? `It reverses on ${result.auto_reversal_date}.` : undefined,
        });
        onClose();
      },
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !create.isPending && onClose()}>
      <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40">
        <JournalDialogHeader icon={BookOpen} title="New journal entry" description="Record something that the bank does not show." />
        <form
          className="px-6 py-5 space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (problems.length === 0 && !create.isPending) save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
            <div className="space-y-1.5">
              <Label htmlFor="entry-date" className={labelClass}>Date</Label>
              <Input id="entry-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} className={inputClass} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="entry-memo" className={labelClass}>Memo</Label>
              <Input id="entry-memo" value={memo} maxLength={500} placeholder="For example: unpaid repair bill" onChange={(event) => setMemo(event.target.value)} className={inputClass} />
            </div>
          </div>
          <JournalLinesEditor lines={lines} onChange={setLines} />
          <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-border/40 bg-muted/30">
            <div>
              <Label htmlFor="entry-auto-reverse" className="text-[14px] font-medium text-foreground">Reverse next month</Label>
              <p className="text-[13px] text-muted-foreground">
                A second entry with opposite sides posts on the first day of the next month. Use this for a bill that is unpaid at month end.
              </p>
            </div>
            <Switch id="entry-auto-reverse" checked={autoReverse} onCheckedChange={setAutoReverse} className="data-[state=checked]:bg-foreground" />
          </div>
          <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-border/40 bg-muted/30">
            <div>
              <Label htmlFor="entry-adjusting" className="text-[14px] font-medium text-foreground">Year-end adjusting entry</Label>
              <p className="text-[13px] text-muted-foreground">Marks an entry that your accountant gave you at the end of the year.</p>
            </div>
            <Switch id="entry-adjusting" checked={isAdjusting} onCheckedChange={setIsAdjusting} className="data-[state=checked]:bg-foreground" />
          </div>
          {create.error && <p role="alert" className="text-[13px] text-destructive">{errorText(create.error)}</p>}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {problems.length > 0 && <p id="entry-problem" className="text-[13px] text-muted-foreground mr-auto">{problems[0]}</p>}
            <Button type="button" variant="ghost" className={ghostButton} onClick={onClose} disabled={create.isPending}>Cancel</Button>
            <Button type="submit" className={primaryButton} disabled={problems.length > 0 || create.isPending} aria-describedby={problems.length > 0 ? 'entry-problem' : undefined}>
              {create.isPending ? 'Saving…' : 'Save entry'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
