import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Download, Plus } from 'lucide-react';

import { errorText, fetchAllJournalEntries, useJournalEntries, type JournalEntry, type JournalEntryFilter } from '@/hooks/useJournalEntries';
import { useToast } from '@/hooks/use-toast';
import { formatCents } from '@/lib/journalEntryDraft';
import { entryStatus, entryTypeLabel, EXPORT_HEADERS, exportRows } from '@/lib/journalEntryLabels';
import { exportToCSV, generateCSVFilename } from '@/utils/csvExport';

import { EntryDetailDialog } from './EntryDetailDialog';
import { NewEntryDialog } from './NewEntryDialog';
import { EmptyState, LoadError, LoadingRows, Pager } from './TabStates';
import { badgeClass, inputClass, labelClass, primaryButton } from './styles';

interface TabProps {
  restaurantId: string;
  today: string;
  canEdit: boolean;
}

export function EntriesTab({ restaurantId, today, canEdit }: Readonly<TabProps>) {
  // The first page shows this year and the reversals of the next month.
  const [filter, setFilter] = useState<JournalEntryFilter>({ start: `${today.slice(0, 4)}-01-01`, end: `${Number(today.slice(0, 4)) + 1}-01-31`, scope: 'own' });
  const [page, setPage] = useState(0);
  const [isNewOpen, setIsNewOpen] = useState(false);
  const [openEntry, setOpenEntry] = useState<JournalEntry | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const { data, isLoading, error, refetch } = useJournalEntries(restaurantId, filter, page);
  const { toast } = useToast();

  const change = (next: Partial<JournalEntryFilter>) => {
    setPage(0);
    setFilter({ ...filter, ...next });
  };

  const exportFile = async () => {
    setIsExporting(true);
    try {
      const entries = await fetchAllJournalEntries(restaurantId, filter);
      exportToCSV({ data: exportRows(entries), headers: EXPORT_HEADERS, filename: generateCSVFilename('journal_entries', `${filter.start}_${filter.end}`) });
    } catch (exportError) {
      toast({ title: 'The export failed', description: errorText(exportError), variant: 'destructive' });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="entries-start" className={labelClass}>From</Label>
          <Input id="entries-start" type="date" value={filter.start} onChange={(event) => event.target.value && change({ start: event.target.value })} className={inputClass} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="entries-end" className={labelClass}>To</Label>
          <Input id="entries-end" type="date" value={filter.end} onChange={(event) => event.target.value && change({ end: event.target.value })} className={inputClass} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="entries-scope" className={labelClass}>Show</Label>
          <Select value={filter.scope} onValueChange={(scope) => change({ scope: scope as JournalEntryFilter['scope'] })}>
            <SelectTrigger id="entries-scope" className={`${inputClass} w-52`}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="own">Entries made here</SelectItem>
              <SelectItem value="all">All entries of the books</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2 sm:ml-auto">
          <Button variant="outline" className="h-9 rounded-lg text-[13px]" onClick={exportFile} disabled={isExporting || !data?.entries.length}>
            <Download className="h-4 w-4 mr-1.5" /> {isExporting ? 'Exporting…' : 'Export CSV'}
          </Button>
          {canEdit && (
            <Button className={primaryButton} onClick={() => setIsNewOpen(true)}>
              <Plus className="h-4 w-4 mr-1.5" /> New entry
            </Button>
          )}
        </div>
      </div>

      {isLoading && <LoadingRows />}
      {error && <LoadError error={error} onRetry={refetch} />}
      {data && data.entries.length === 0 && (
        <EmptyState title="No entries in this period">Add an entry for something that the bank does not show, for example an unpaid bill at month end.</EmptyState>
      )}
      {data && data.entries.length > 0 && (
        <ul className="space-y-2">
          {data.entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => setOpenEntry(entry)}
                className="w-full text-left flex items-center justify-between gap-4 p-4 rounded-xl border border-border/40 bg-background hover:border-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium text-foreground">{entry.description}</span>
                  <span className="flex flex-wrap items-center gap-2 mt-1 text-[13px] text-muted-foreground">
                    {entry.entry_date}
                    <span className={badgeClass}>{entryTypeLabel(entry.reference_type)}</span>
                    {entry.entry_kind === 'adjusting' && <span className={badgeClass}>Adjusting</span>}
                    {entryStatus(entry) !== 'Active' && <span className={badgeClass}>{entryStatus(entry)}</span>}
                  </span>
                </span>
                <span className="shrink-0 text-[14px] font-medium tabular-nums text-foreground">{formatCents(Math.round(Number(entry.total_debit) * 100))}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {data && <Pager page={page} hasMore={data.hasMore} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} />}

      {isNewOpen && <NewEntryDialog restaurantId={restaurantId} today={today} onClose={() => setIsNewOpen(false)} />}
      {openEntry && <EntryDetailDialog restaurantId={restaurantId} entry={openEntry} today={today} canEdit={canEdit} onClose={() => setOpenEntry(null)} />}
    </div>
  );
}
