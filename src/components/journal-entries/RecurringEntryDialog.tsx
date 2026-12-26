import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

import { Repeat } from 'lucide-react';

import { errorText } from '@/hooks/useJournalEntries';
import { useSaveRecurringEntry, type RecurringEntry, type RecurringFrequency } from '@/hooks/useRecurringEntries';
import { useToast } from '@/hooks/use-toast';
import { checkDraft, fromPostLines, newDraftLine, toPostLines } from '@/lib/journalEntryDraft';

import { JournalDialogHeader } from './JournalDialogHeader';
import { JournalLinesEditor } from './JournalLinesEditor';
import { ghostButton, inputClass, labelClass, primaryButton } from './styles';

interface RecurringEntryDialogProps {
  restaurantId: string;
  today: string;
  /** Only an owner can use automatic posting. */
  isOwner: boolean;
  entry: RecurringEntry | null;
  onClose: () => void;
}

export function RecurringEntryDialog({ restaurantId, today, isOwner, entry, onClose }: Readonly<RecurringEntryDialogProps>) {
  // One id for each draft, so a retry does not make a second template.
  const [id] = useState(() => entry?.id ?? crypto.randomUUID());
  const [memo, setMemo] = useState(entry?.memo ?? '');
  const [frequency, setFrequency] = useState<RecurringFrequency>(entry?.frequency ?? 'monthly');
  const [startDate, setStartDate] = useState(entry?.start_date ?? today);
  const [endDate, setEndDate] = useState(entry?.end_date ?? '');
  const [autoPost, setAutoPost] = useState(entry?.auto_post ?? false);
  const [isActive, setIsActive] = useState(entry?.is_active ?? true);
  const [lines, setLines] = useState(() => (entry ? fromPostLines(entry.lines) : [newDraftLine(), newDraftLine()]));
  const save = useSaveRecurringEntry(restaurantId);
  const { toast } = useToast();

  const problems = checkDraft({ date: startDate, memo, lines });
  if (endDate && endDate < startDate) problems.push('The last date is before the first date.');
  const isLocked = autoPost && !isOwner;

  const submit = () =>
    save.mutate({
      id, memo: memo.trim(), lines: toPostLines(lines), frequency, start_date: startDate, end_date: endDate || null, auto_post: autoPost, is_active: isActive, updated_at: entry?.updated_at,
    }, {
      onSuccess: () => {
        toast({ title: 'Recurring entry saved' });
        onClose();
      },
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40">
        <JournalDialogHeader icon={Repeat} title={entry ? 'Edit recurring entry' : 'New recurring entry'} description="An entry that repeats, for example prepaid insurance." />
        <form
          className="px-6 py-5 space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (problems.length === 0 && !isLocked && !save.isPending) submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="recurring-memo" className={labelClass}>Memo</Label>
            <Input id="recurring-memo" value={memo} maxLength={500} onChange={(event) => setMemo(event.target.value)} className={inputClass} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="recurring-frequency" className={labelClass}>Repeats</Label>
              <Select value={frequency} onValueChange={(value) => setFrequency(value as RecurringFrequency)}>
                <SelectTrigger id="recurring-frequency" className={inputClass}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Each month</SelectItem>
                  <SelectItem value="quarterly">Each quarter</SelectItem>
                  <SelectItem value="yearly">Each year</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="recurring-start" className={labelClass}>First date</Label>
              <Input id="recurring-start" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} className={inputClass} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="recurring-end" className={labelClass}>Last date (optional)</Label>
              <Input id="recurring-end" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} className={inputClass} />
            </div>
          </div>
          <JournalLinesEditor lines={lines} onChange={setLines} />
          <div className="rounded-xl border border-border/40 bg-muted/30 divide-y divide-border/40">
            <div className="flex items-center justify-between gap-4 p-4">
              <div>
                <Label htmlFor="recurring-auto" className="text-[14px] font-medium text-foreground">Post automatically</Label>
                <p className="text-[13px] text-muted-foreground">
                  {isOwner ? 'When this is off, each entry waits for an approval.' : 'Only an owner can turn this on.'}
                </p>
              </div>
              <Switch id="recurring-auto" checked={autoPost} onCheckedChange={setAutoPost} disabled={!isOwner && !autoPost} className="data-[state=checked]:bg-foreground" />
            </div>
            <div className="flex items-center justify-between gap-4 p-4">
              <div>
                <Label htmlFor="recurring-active" className="text-[14px] font-medium text-foreground">Active</Label>
                <p className="text-[13px] text-muted-foreground">When this is off, no new entries are made.</p>
              </div>
              <Switch id="recurring-active" checked={isActive} onCheckedChange={setIsActive} className="data-[state=checked]:bg-foreground" />
            </div>
          </div>
          {isLocked && <p className="text-[13px] text-muted-foreground">An owner turned on automatic posting. To save a change, turn it off or ask an owner.</p>}
          {save.error && <p role="alert" className="text-[13px] text-destructive">{errorText(save.error)}</p>}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {problems.length > 0 && <p className="text-[13px] text-muted-foreground mr-auto">{problems[0]}</p>}
            <Button type="button" variant="ghost" className={ghostButton} onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button type="submit" className={primaryButton} disabled={problems.length > 0 || isLocked || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
