import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { ClipboardCheck } from 'lucide-react';

import { useChartOfAccounts } from '@/hooks/useChartOfAccounts';
import { errorText } from '@/hooks/useJournalEntries';
import { useApproveOccurrence, useSkipOccurrence, type LedgerOccurrence } from '@/hooks/useRecurringEntries';
import { useToast } from '@/hooks/use-toast';

import { JournalDialogHeader } from './JournalDialogHeader';
import { LinesTable } from './LinesTable';
import { LoadingRows } from './TabStates';
import { ghostButton, inputClass, labelClass, noticeClass, primaryButton } from './styles';

interface OccurrenceDialogProps {
  restaurantId: string;
  occurrence: LedgerOccurrence;
  onClose: () => void;
}

/** The person approves the lines that this dialog shows. The version stops an approval of other lines. */
export function OccurrenceDialog({ restaurantId, occurrence, onClose }: Readonly<OccurrenceDialogProps>) {
  const { accounts, loading, error: accountsError } = useChartOfAccounts(restaurantId);
  const [date, setDate] = useState(occurrence.entry_date);
  const [isSkipping, setIsSkipping] = useState(false);
  const [reason, setReason] = useState('');
  const approve = useApproveOccurrence();
  const skip = useSkipOccurrence();
  const { toast } = useToast();
  const names = useMemo(() => new Map(accounts.map((a) => [a.id, `${a.account_code} ${a.account_name}`])), [accounts]);

  const { id, version } = occurrence;
  // A person must see each account before the approval.
  const hasNames = occurrence.lines.every((line) => names.has(line.account_id));
  const isBusy = approve.isPending || skip.isPending;
  const error = approve.error ?? skip.error ?? accountsError;

  const onApprove = () =>
    approve.mutate({ id, version, entryDate: date === occurrence.entry_date ? undefined : date }, {
      onSuccess: (result) => {
        if (result.status === 'blocked') {
          toast({ title: 'The entry waits', description: result.reason ?? undefined, variant: 'destructive' });
        } else {
          toast({ title: result.status === 'skipped' ? 'This entry was already skipped' : 'Entry posted' });
        }
        onClose();
      },
    });
  const onSkip = () =>
    skip.mutate({ id, version, reason: reason.trim() }, {
      onSuccess: (result) => {
        toast({ title: result.status === 'posted' ? 'This entry was already posted' : 'Entry skipped' });
        onClose();
      },
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !isBusy && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40">
        <JournalDialogHeader icon={ClipboardCheck} title={occurrence.description} description="Check the entry before it posts." />
        <div className="px-6 py-5 space-y-5">
          {occurrence.reason && <p className={noticeClass}>{occurrence.reason}. The system tries again each hour. You can also choose a date in an open month.</p>}
          {loading ? <LoadingRows /> : <LinesTable
            lines={occurrence.lines.map((line, index) => ({
              id: String(index), account: names.get(line.account_id) ?? 'Unknown account',
              debit: Number(line.debit ?? 0), credit: Number(line.credit ?? 0), note: line.description,
            }))}
          />}
          {!loading && !accountsError && !hasNames && (
            <p role="alert" className="text-[13px] text-destructive">An account of this entry is not active. Change the recurring entry or skip this one.</p>
          )}
          {isSkipping ? (
            <div className="space-y-1.5">
              <Label htmlFor="skip-reason" className={labelClass}>Reason to skip</Label>
              <Input id="skip-reason" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} className={inputClass} />
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="occurrence-date" className={labelClass}>Entry date</Label>
              <Input id="occurrence-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} className={`${inputClass} w-44`} />
            </div>
          )}
          {error && <p role="alert" className="text-[13px] text-destructive">{errorText(error)}</p>}
          <div className="flex justify-end gap-2">
            {isSkipping ? (
              <>
                <Button variant="ghost" className={ghostButton} onClick={() => setIsSkipping(false)} disabled={isBusy}>Back</Button>
                <Button variant="destructive" size="sm" onClick={onSkip} disabled={!reason.trim() || isBusy}>Skip this entry</Button>
              </>
            ) : (
              <>
                <Button variant="ghost" className={ghostButton} onClick={() => setIsSkipping(true)} disabled={isBusy}>Skip</Button>
                <Button className={primaryButton} onClick={onApprove} disabled={!date || !hasNames || isBusy}>{approve.isPending ? 'Posting…' : 'Approve and post'}</Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
