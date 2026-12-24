import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { AlertTriangle, Upload } from 'lucide-react';

import { useChartOfAccounts, type ChartAccount } from '@/hooks/useChartOfAccounts';
import { errorText } from '@/hooks/useJournalEntries';
import { useCurrentOpening, useOpeningOverlap, usePostOpeningBalances, type CurrentOpening, type OpeningOverlap } from '@/hooks/useOpeningBalances';
import { useToast } from '@/hooks/use-toast';
import { checkLines, fromPostLines, newDraftLine, toPostLines, type DraftLine } from '@/lib/journalEntryDraft';
import { parseTrialBalanceCsv, suggestAccountId, type ParsedTrialBalance } from '@/lib/trialBalanceCsv';

import { JournalLinesEditor } from './JournalLinesEditor';
import { LinesTable } from './LinesTable';
import { LoadError, LoadingRows } from './TabStates';
import { inputClass, labelClass, noticeClass, primaryButton } from './styles';

interface OpeningBalancesTabProps {
  restaurantId: string;
  canEdit: boolean;
}

export function OpeningBalancesTab({ restaurantId, canEdit }: Readonly<OpeningBalancesTabProps>) {
  const current = useCurrentOpening(restaurantId);
  const { accounts, loading, error: accountsError, refetch: refetchAccounts } = useChartOfAccounts(restaurantId);
  if (current.error) return <LoadError error={current.error} onRetry={current.refetch} />;
  if (accountsError) return <LoadError error={accountsError} onRetry={refetchAccounts} />;
  if (current.isLoading || loading) return <LoadingRows />;
  // A new key starts a new form after each posting.
  return <OpeningForm key={current.data?.id ?? 'none'} restaurantId={restaurantId} canEdit={canEdit} current={current.data ?? null} accounts={accounts} />;
}

const cents = (value: number) => (value ? (value / 100).toFixed(2) : '');

function OverlapNotice({ overlap }: Readonly<{ overlap: OpeningOverlap }>) {
  return (
    <div className="space-y-3">
      <div className={noticeClass} role="alert">
        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <p>
          The books already have {overlap.entry_count} {overlap.entry_count === 1 ? 'entry' : 'entries'} on or before this date
          ({overlap.first_date === overlap.last_date ? overlap.first_date : `${overlap.first_date} to ${overlap.last_date}`}). Your opening balances also contain these amounts, so the books count them two times.
          Choose a date before the first entry, or check the total by account below.
        </p>
      </div>
      <LinesTable
        lines={overlap.accounts.map((a) => ({ id: a.account_id, account: `${a.account_code} ${a.account_name}`, debit: Number(a.debit), credit: Number(a.credit) }))}
      />
    </div>
  );
}

interface OpeningFormProps extends OpeningBalancesTabProps {
  current: CurrentOpening | null;
  accounts: ChartAccount[];
}

function OpeningForm({ restaurantId, canEdit, current, accounts }: Readonly<OpeningFormProps>) {
  const isTrialBalance = current?.isTrialBalance ?? false;
  const [date, setDate] = useState(isTrialBalance ? current!.entry_date : '');
  const [lines, setLines] = useState<DraftLine[]>(() => (isTrialBalance ? fromPostLines(current!.lines) : [newDraftLine(), newDraftLine()]));
  const [file, setFile] = useState<ParsedTrialBalance | null>(null);
  /** The fingerprint of the overlap that the user accepted. */
  const [accepted, setAccepted] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const overlap = useOpeningOverlap(restaurantId, date);
  const post = usePostOpeningBalances(restaurantId);
  const { toast } = useToast();

  const problems = checkLines(lines);
  if (!date) problems.unshift('The date is missing.');
  const count = overlap.data?.entry_count ?? 0;
  const fingerprint = overlap.data?.fingerprint ?? null;
  const mustAccept = count > 0 && accepted !== fingerprint;
  const canPost = canEdit && problems.length === 0 && !!overlap.data && !mustAccept && !post.isPending;

  const readFile = async (selected: File) => {
    const parsed = parseTrialBalanceCsv(await selected.text());
    setFile(parsed);
    setAccepted(null);
    if (parsed.error) return;
    if (parsed.asOfDate) setDate(parsed.asOfDate);
    // The note keeps the name of the file, so the user can map each row.
    setLines(parsed.rows.map((row) => newDraftLine({
      accountId: suggestAccountId(row, accounts) ?? '',
      debit: cents(row.debitCents),
      credit: cents(row.creditCents),
      note: [row.accountCode, row.accountName].filter(Boolean).join(' '),
    })));
  };

  const save = () =>
    post.mutate({ date, lines: toPostLines(lines), overlapSeen: fingerprint, fromFile: !!file && !file.error }, {
      onSuccess: (result) => {
        if (result.status === 'overlap') {
          setAccepted(null);
          toast({ title: 'New entries exist before this date', description: 'Check the total by account again.', variant: 'destructive' });
          return;
        }
        toast({ title: result.status === 'unchanged' ? 'The opening balances did not change' : 'Opening balances posted' });
      },
    });

  const unmapped = lines.filter((line) => !line.accountId && (line.debit || line.credit)).length;

  return (
    <div className="space-y-5">
      <p className="text-[14px] text-muted-foreground max-w-2xl">
        Enter the trial balance of your old system at the end of one day. It posts as one entry, and it replaces the opening balance that you have now.
      </p>
      {current && (
        <p className="text-[13px] text-foreground">
          {isTrialBalance ? `Your books start from the balances of ${current.entry_date}.` : `Your books have one opening number on ${current.entry_date}. A trial balance replaces it.`}
        </p>
      )}

      <fieldset disabled={!canEdit} className="space-y-5 min-w-0">
        <legend className="sr-only">Opening trial balance</legend>
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="opening-date" className={labelClass}>Balances at the end of</Label>
            <Input id="opening-date" type="date" value={date} onChange={(event) => { setDate(event.target.value); setAccepted(null); }} className={`${inputClass} w-48`} />
          </div>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            tabIndex={-1}
            aria-label="Trial balance CSV file"
            onChange={(event) => {
              const selected = event.target.files?.[0];
              // The same file can be chosen again after a correction.
              event.target.value = '';
              if (selected) void readFile(selected);
            }}
          />
          <Button type="button" variant="outline" className="h-10 rounded-lg text-[13px]" onClick={() => fileInput.current?.click()}>
            <Upload className="h-4 w-4 mr-1.5" /> Import a CSV file
          </Button>
          <p className="text-[13px] text-muted-foreground pb-2.5">Wave and QuickBooks trial balance files.</p>
        </div>

        {file?.error && <p role="alert" className="text-[13px] text-destructive">{file.error}</p>}
        {file && !file.error && (
          <div className="text-[13px] text-muted-foreground space-y-1" role="status">
            <p>{file.rows.length} accounts read.{unmapped > 0 && ` Choose an account for ${unmapped} of them.`}</p>
            {file.skipped.length > 0 && <p>Total rows that are not imported: {file.skipped.map((s) => `${s.text} (row ${s.rowNumber})`).join(', ')}.</p>}
          </div>
        )}

        <JournalLinesEditor lines={lines} onChange={setLines} />
      </fieldset>

      {overlap.isLoading && <p role="status" className="text-[13px] text-muted-foreground">The system checks the entries before this date…</p>}
      {date && overlap.error && <LoadError error={overlap.error} onRetry={overlap.refetch} />}
      {overlap.data && count > 0 && (
        <div className="space-y-3">
          <OverlapNotice overlap={overlap.data} />
          {canEdit && (
            <div className="flex items-start gap-2">
              <Checkbox id="overlap-accept" checked={!mustAccept} onCheckedChange={(checked) => setAccepted(checked === true ? fingerprint : null)} className="mt-0.5" />
              <Label htmlFor="overlap-accept" className="text-[13px] font-normal text-foreground">
                I checked the {count === 1 ? 'entry' : `${count} entries`} on or before this date. Post the opening balances with this date.
              </Label>
            </div>
          )}
        </div>
      )}
      {post.error && <p role="alert" className="text-[13px] text-destructive">{errorText(post.error)}</p>}
      {canEdit && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {(problems[0] ?? (mustAccept ? 'Check the entries before this date.' : null)) && (
            <p className="text-[13px] text-muted-foreground mr-auto">{problems[0] ?? 'Check the entries before this date.'}</p>
          )}
          <Button className={primaryButton} disabled={!canPost} onClick={save}>{post.isPending ? 'Posting…' : 'Post opening balances'}</Button>
        </div>
      )}
    </div>
  );
}
