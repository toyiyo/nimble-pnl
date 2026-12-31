import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

import { FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';

import { useImportPayroll, useLastPayrollProvider, type PayrollImportResult } from '@/hooks/usePayrollLedger';

import { applyDepartmentMap, unknownDepartments } from '@/lib/payrollImport/departments';
import { changeText, formatDay, outdatedText, payrollErrorText, RUN_LABEL } from '@/lib/payrollImport/labels';
import { parsePayrollJournal, type ColumnUses, type FixedDates, type JournalResult } from '@/lib/payrollImport/payrollJournal';
import { providerError, providerLabel, type ProviderChoice } from '@/lib/payrollImport/providers';
import type { NormalizedPayroll } from '@/lib/payrollImport/types';
import { formatCurrency } from '@/lib/utils';

import { ColumnMapForm } from './ColumnMapForm';
import { DepartmentMapForm } from './DepartmentMapForm';
import { LedgerDialogHeader } from './LedgerDialogHeader';
import { PayrollProviderFields } from './PayrollProviderFields';
import { PayrollTotalsForm } from './PayrollTotalsForm';
import { GHOST_CLASS, INPUT_CLASS, LABEL_CLASS, PRIMARY_CLASS } from './styles';

interface PreviewItem {
  payroll: NormalizedPayroll;
  preview: PayrollImportResult | null;
  error: string | null;
  done: boolean;
  /** The user said that this is a second payroll. A retry sends the same id. */
  newImportId?: string;
}

/** The file that the user selected. It stays in the browser. */
interface SelectedFile {
  text: string;
  columns: Pick<JournalResult, 'header' | 'uses' | 'missing'>;
  dates: FixedDates;
  /** The user reads the file more than one time. Each read starts the form again. */
  readNumber: number;
}

interface ImportPayrollDialogProps {
  restaurantId: string;
  departments: string[];
  canAddDepartment: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const SOURCES = [
  { key: 'totals', label: 'Type the totals' },
  { key: 'file', label: 'Journal file' },
] as const;

export function ImportPayrollDialog({
  restaurantId, departments, canAddDepartment, open, onOpenChange,
}: ImportPayrollDialogProps) {
  const importPayroll = useImportPayroll(restaurantId);
  const { data: lastProvider, isFetching, error: providerQueryError } = useLastPayrollProvider(open ? restaurantId : null);
  const [provider, setProvider] = useState<ProviderChoice | null>(null);
  const isProviderLoading = isFetching && !provider;
  const [providerChanges, setProviderChanges] = useState(0);
  const [file, setFile] = useState<SelectedFile | null>(null);
  const [isMapOpen, setIsMapOpen] = useState(false);
  const [source, setSource] = useState<'totals' | 'file'>('totals');
  const [items, setItems] = useState<PreviewItem[]>([]);
  const [messages, setMessages] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });
  const [isReading, setIsReading] = useState(false);
  // Payrolls with a label that is not in the list. They wait for the user.
  const [unmapped, setUnmapped] = useState<NormalizedPayroll[]>([]);
  // A preview that ends after a close, or after a newer one starts, is stale.
  const runId = useRef(0);

  // Take the last provider one time. An import of a different user must not change an open form.
  useEffect(() => {
    // A value that the query reads again can be old, for example after an undo.
    if (open && !isFetching && lastProvider) setProvider((current) => current ?? lastProvider);
  }, [open, isFetching, lastProvider]);

  const reset = () => {
    runId.current += 1;
    setItems([]);
    setUnmapped([]);
    setMessages({ errors: [], warnings: [] });
    setIsReading(false);
    setFile(null);
    setIsMapOpen(false);
  };

  const close = (next: boolean) => {
    if (!next) {
      reset();
      // The next import starts with the provider of the last import.
      setProvider(null);
    }
    onOpenChange(next);
  };

  const loadPreview = async (payroll: NormalizedPayroll, newImportId?: string): Promise<PreviewItem> => {
    try {
      const preview = await importPayroll.mutateAsync({ payroll, dryRun: true, newImportId });
      return { payroll, preview, error: null, done: false, newImportId };
    } catch (error) {
      return { payroll, preview: null, error: payrollErrorText(error), done: false, newImportId };
    }
  };

  const showPreviews = async (payrolls: NormalizedPayroll[], run: number) => {
    const next = await Promise.all(payrolls.map((payroll) => loadPreview(payroll)));
    if (run === runId.current) setItems(next);
  };

  // The browser reads the file here. Only the totals leave it.
  const readFile = async (getText: () => Promise<string>, uses?: ColumnUses, dates: FixedDates = {}) => {
    const readNumber = (file?.readNumber ?? 0) + 1;
    reset();
    const noProvider = providerError(provider);
    if (!provider || noProvider) {
      setMessages({ errors: [noProvider ?? ''], warnings: [] });
      return;
    }
    const run = runId.current;
    setIsReading(true);
    try {
      const text = await getText();
      const { payrolls, errors, warnings, ...columns } = parsePayrollJournal(text, { ...provider, uses, dates });
      if (run !== runId.current) return;
      setFile({ text, columns, dates, readNumber });
      // A row that does not agree can have a cause in a column with no use.
      setIsMapOpen(columns.missing.length > 0 || (errors.length > 0 && warnings.length > 0));
      // The column form names the missing columns.
      setMessages({ errors: columns.missing.length > 0 ? [] : errors, warnings });
      if (unknownDepartments(payrolls, departments).length > 0) setUnmapped(payrolls);
      else await showPreviews(payrolls.map((payroll) => applyDepartmentMap(payroll, departments, {})), run);
    } catch {
      if (run === runId.current) setMessages({ errors: ['The browser cannot read this file.'], warnings: [] });
    } finally {
      if (run === runId.current) setIsReading(false);
    }
  };

  const handleFile = (selected: File | undefined) => {
    if (selected) void readFile(() => selected.text());
  };

  const handleMap = (map: Record<string, string>, added: string[]) => {
    // The list on the screen can be older than the names that the user added.
    const payrolls = unmapped.map((payroll) => applyDepartmentMap(payroll, [...departments, ...added], map));
    setUnmapped([]);
    void showPreviews(payrolls, runId.current);
  };

  const handleSecond = async (index: number) => {
    const run = runId.current;
    const next = await loadPreview(items[index].payroll, crypto.randomUUID());
    if (run === runId.current) setItems((current) => current.map((old, i) => (i === index ? next : old)));
  };

  const handleProvider = (choice: ProviderChoice) => {
    // A preview of the old provider is not correct after the change.
    reset();
    setProvider(choice);
    setProviderChanges((count) => count + 1);
  };

  const handleTotals = (payroll: NormalizedPayroll) => {
    reset();
    void showPreviews([payroll], runId.current);
  };

  const post = async (index: number) => {
    const run = runId.current;
    const { payroll, preview, newImportId } = items[index];
    const update = (item: Partial<PreviewItem>) => {
      if (run === runId.current) setItems((current) => current.map((old, i) => (i === index ? { ...old, ...item } : old)));
    };
    try {
      // A confirm names the payroll of the preview and its revision.
      const isConfirm = preview?.action === 'needs_confirm';
      const result = await importPayroll.mutateAsync({
        payroll,
        newImportId: isConfirm ? (preview.import_id ?? undefined) : newImportId,
        expectedRevision: isConfirm ? preview.revision : undefined,
      });
      if (result.action === 'needs_confirm' || result.action === 'needs_choice') {
        update(await loadPreview(payroll, newImportId));
        toast.warning('Another user changed this payroll. Read the new preview.');
        return;
      }
      update({ done: true, error: null });
      toast.success(result.action === 'unchanged' ? 'This payroll is already in the books.' : 'The payroll is in the books.');
      if (result.outdated_months?.length) toast.warning(outdatedText(result.outdated_months));
    } catch (error) {
      update({ error: payrollErrorText(error) });
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      {/* A label of the file can be a name, so PostHog does not record this dialog. */}
      <DialogContent className="ph-no-capture max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <LedgerDialogHeader
          icon={FileSpreadsheet}
          title="Import payroll"
          description="Only totals go to the books. No employee name leaves your browser."
        />
        <div className="px-6 border-b border-border/40">
          {SOURCES.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={source === key}
              onClick={() => { reset(); setSource(key); }}
              className={`relative px-0 py-3 mr-6 text-[14px] font-medium transition-colors ${
                source === key ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
              {source === key && <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-foreground" />}
            </button>
          ))}
        </div>
        <div className="px-6 py-5 space-y-5">
          {isProviderLoading ? <Skeleton className="h-16 w-full rounded-lg" /> : (
            <PayrollProviderFields value={provider} onChange={handleProvider} />
          )}
          {providerQueryError && !provider && (
            <p role="status" className="text-[13px] text-muted-foreground">The app cannot read your last provider. Select it here.</p>
          )}
          {source === 'totals' ? (
            <PayrollTotalsForm
              provider={provider}
              isPending={importPayroll.isPending || isProviderLoading}
              onPayroll={handleTotals}
              onErrors={(errors) => { reset(); setMessages({ errors, warnings: [] }); }}
            />
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="payroll-file" className={LABEL_CLASS}>Payroll journal (CSV)</Label>
              <Input
                // A new key clears the file name after a change of the provider.
                key={providerChanges}
                id="payroll-file"
                type="file"
                accept=".csv,text/csv"
                aria-describedby="payroll-file-help"
                disabled={isReading || isProviderLoading}
                onChange={(event) => handleFile(event.target.files?.[0])}
                className={INPUT_CLASS}
              />
              <p id="payroll-file-help" className="text-[13px] text-muted-foreground">
                Export the payroll journal or the payroll register{provider && providerLabel(provider) ? ` from ${providerLabel(provider)}` : ''} as
                a CSV file. The import finds the columns by name. If it does not find one, you select it. Nothing posts
                before you check the entry.
              </p>
            </div>
          )}

          {isReading && <p role="status" className="text-[13px] text-muted-foreground">Reading the file…</p>}
          {source === 'file' && file && file.columns.header.length > 0 && !isMapOpen && (
            <Button variant="ghost" onClick={() => setIsMapOpen(true)} className={GHOST_CLASS}>Change the columns</Button>
          )}
          {source === 'file' && file && isMapOpen && (
            <ColumnMapForm
              key={file.readNumber}
              {...file.columns}
              dates={file.dates}
              onRead={(uses, dates) => void readFile(() => Promise.resolve(file.text), uses, dates)}
            />
          )}
          {messages.errors.length > 0 && (
            <ul role="alert" className="text-[13px] text-destructive space-y-1">
              {messages.errors.slice(0, 10).map((message) => <li key={message}>{message}</li>)}
              {messages.errors.length > 10 && <li>{messages.errors.length - 10} more errors.</li>}
            </ul>
          )}
          {messages.warnings.length > 0 && (
            <ul className="text-[13px] text-foreground space-y-1 p-2.5 rounded-lg bg-warning/10 border border-warning/20">
              {messages.warnings.map((message) => <li key={message}>{message}</li>)}
            </ul>
          )}

          {unmapped.length > 0 && (
            <DepartmentMapForm
              restaurantId={restaurantId}
              labels={unknownDepartments(unmapped, departments)}
              departments={departments}
              canAddDepartment={canAddDepartment}
              onContinue={handleMap}
            />
          )}

          {items.map((item, index) => (
            <PayrollPreview
              key={[item.payroll.period_start, item.payroll.period_end, item.payroll.check_date, item.payroll.run_type].join('|')}
              item={item}
              isPending={importPayroll.isPending}
              onPost={() => void post(index)}
              onSecond={() => void handleSecond(index)}
            />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The text for a payroll that needs no post. */
function closedText({ preview, done }: PreviewItem): string | null {
  if (done) return 'This payroll is now in the books.';
  if (preview?.action === 'unchanged') return 'This payroll is already in the books. There is no change.';
  if (preview?.action === 'nothing_to_post') return 'All totals of this payroll are zero. There is nothing to post.';
  return null;
}

interface PayrollPreviewProps {
  item: PreviewItem;
  isPending: boolean;
  onPost: () => void;
  onSecond: () => void;
}

function PayrollPreview({ item, isPending, onPost, onSecond }: PayrollPreviewProps) {
  const { payroll, preview, error } = item;
  const closed = closedText(item);
  const isChange = preview?.action === 'needs_confirm';
  const isChoice = preview?.action === 'needs_choice';
  const isOtherProvider = Boolean(isChange && preview.changes.some(({ field }) => field === 'provider'));
  const canBeSecond = isChoice || Boolean(isChange && preview.can_be_second);

  return (
    <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 className="text-[13px] font-semibold text-foreground">
          {formatDay(payroll.period_start)} to {formatDay(payroll.period_end)}
        </h3>
        <p className="text-[13px] text-muted-foreground">
          {RUN_LABEL[payroll.run_type]} · Check date {formatDay(payroll.check_date)}
        </p>
      </div>
      <div className="p-4 space-y-4">
        {error && <p role="alert" className="text-[13px] text-destructive">{error}</p>}
        {closed && <p role="status" className="text-[13px] text-muted-foreground">{closed}</p>}
        {!closed && preview && (
          <>
            {preview.similar_check_date && (
              <p className="text-[13px] text-foreground p-2.5 rounded-lg bg-warning/10 border border-warning/20">
                The books already have a similar payroll for this period, with check date {formatDay(preview.similar_check_date)}.
                If this is the same payroll, undo that one first.
              </p>
            )}
            {isChange && (preview.changes.length === 0 ? (
              <p className="text-[14px] font-medium text-foreground">Another user undid this payroll. You can post it again.</p>
            ) : (
              <div className="space-y-1">
                <p className="text-[14px] font-medium text-foreground">
                  {isOtherProvider
                    ? 'The books already have a payroll with these dates from a different provider. If this is the same payroll, replace the entry. These values are different:'
                    : 'This payroll is already in the books. These values are different:'}
                </p>
                <ul className="text-[13px] text-foreground space-y-1">
                  {preview.changes.map((change) => (
                    <li key={`${change.department}-${change.field}`}>{changeText(change)}</li>
                  ))}
                </ul>
              </div>
            ))}
            {isChoice && (
              <p className="text-[14px] font-medium text-foreground">
                The books already have a payroll with these dates. If this is the same payroll, close this window.
              </p>
            )}
            {preview.lines && <EntryLines lines={preview.lines} />}
            <div className="flex flex-wrap justify-end gap-2">
              {canBeSecond && (
                <Button
                  variant={isChoice ? 'default' : 'ghost'}
                  onClick={onSecond}
                  disabled={isPending}
                  className={isChoice ? PRIMARY_CLASS : GHOST_CLASS}
                >
                  This is a second payroll
                </Button>
              )}
              {!isChoice && (
                <Button onClick={onPost} disabled={isPending} className={PRIMARY_CLASS}>
                  {isChange && preview.changes.length > 0 ? 'Replace the entry' : 'Post payroll'}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function EntryLines({ lines }: { lines: NonNullable<PayrollImportResult['lines']> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <caption className="sr-only">Entry preview</caption>
        <thead>
          <tr className="text-muted-foreground">
            <th scope="col" className="text-left font-medium py-1">Account</th>
            <th scope="col" className="text-right font-medium py-1">Debit</th>
            <th scope="col" className="text-right font-medium py-1">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={`${line.description}-${line.account_code}`} className="border-t border-border/40">
              <td className="py-1.5 pr-2">
                <span className="text-foreground">{line.account_name}</span>
                <span className="block text-muted-foreground">{line.description}</span>
              </td>
              <td className="py-1.5 text-right tabular-nums">{line.debit ? formatCurrency(line.debit) : ''}</td>
              <td className="py-1.5 text-right tabular-nums">{line.credit ? formatCurrency(line.credit) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
