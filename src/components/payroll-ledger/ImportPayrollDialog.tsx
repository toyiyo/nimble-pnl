import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';

import { useImportPayroll, type PayrollImportResult } from '@/hooks/usePayrollLedger';

import { parseGustoJournal } from '@/lib/payrollImport/gustoJournal';
import { fieldLabel, formatDay, payrollErrorText, RUN_LABEL } from '@/lib/payrollImport/labels';
import type { NormalizedPayroll } from '@/lib/payrollImport/types';
import { formatCurrency } from '@/lib/utils';

import { LedgerDialogHeader } from './LedgerDialogHeader';

interface PreviewItem {
  payroll: NormalizedPayroll;
  preview: PayrollImportResult | null;
  error: string | null;
  done: boolean;
}

interface ImportPayrollDialogProps {
  restaurantId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ImportPayrollDialog({ restaurantId, open, onOpenChange }: ImportPayrollDialogProps) {
  const importPayroll = useImportPayroll(restaurantId);
  const [items, setItems] = useState<PreviewItem[]>([]);
  const [messages, setMessages] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });
  const [isReading, setIsReading] = useState(false);

  const close = (next: boolean) => {
    if (!next) {
      setItems([]);
      setMessages({ errors: [], warnings: [] });
    }
    onOpenChange(next);
  };

  const loadPreview = async (payroll: NormalizedPayroll): Promise<PreviewItem> => {
    try {
      const preview = await importPayroll.mutateAsync({ payroll, dryRun: true });
      return { payroll, preview, error: null, done: false };
    } catch (error) {
      return { payroll, preview: null, error: payrollErrorText(error), done: false };
    }
  };

  // The browser reads the file here. Only the department totals leave it.
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setIsReading(true);
    setItems([]);
    try {
      const { payrolls, errors, warnings } = parseGustoJournal(await file.text());
      setMessages({ errors, warnings });
      const next: PreviewItem[] = [];
      for (const payroll of payrolls) next.push(await loadPreview(payroll));
      setItems(next);
    } catch {
      setMessages({ errors: ['The browser cannot read this file.'], warnings: [] });
    } finally {
      setIsReading(false);
    }
  };

  const update = (index: number, item: Partial<PreviewItem>) =>
    setItems((current) => current.map((old, i) => (i === index ? { ...old, ...item } : old)));

  const post = async (index: number) => {
    const { payroll, preview } = items[index];
    try {
      const result = await importPayroll.mutateAsync({
        payroll,
        expectedRevision: preview?.action === 'needs_confirm' ? preview.revision : undefined,
      });
      if (result.action === 'needs_confirm') {
        update(index, { preview: result });
        toast.warning('Another user changed this payroll. Read the new difference.');
        return;
      }
      update(index, { done: true, error: null });
      toast.success(result.action === 'unchanged' ? 'This payroll is already in the books.' : 'The payroll is in the books.');
    } catch (error) {
      update(index, { error: payrollErrorText(error) });
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <LedgerDialogHeader
          icon={FileSpreadsheet}
          title="Import payroll"
          description="Your browser reads the file. Only department totals go to the books."
        />
        <div className="px-6 py-5 space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="payroll-file" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
              Gusto payroll journal (CSV)
            </Label>
            <Input
              id="payroll-file"
              type="file"
              accept=".csv,text/csv"
              disabled={isReading}
              onChange={(event) => void handleFile(event.target.files?.[0])}
              className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg"
            />
          </div>

          {isReading && <p role="status" className="text-[13px] text-muted-foreground">Reading the file…</p>}
          {messages.errors.length > 0 && (
            <ul role="alert" className="text-[13px] text-destructive space-y-1">
              {messages.errors.slice(0, 10).map((message) => <li key={message}>{message}</li>)}
              {messages.errors.length > 10 && <li>{messages.errors.length - 10} more errors.</li>}
            </ul>
          )}
          {messages.warnings.length > 0 && (
            <ul className="text-[13px] text-foreground space-y-1 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20">
              {messages.warnings.map((message) => <li key={message}>{message}</li>)}
            </ul>
          )}

          {items.map((item, index) => (
            <PayrollPreview
              key={`${item.payroll.period_start}-${item.payroll.check_date}-${item.payroll.run_type}`}
              item={item}
              isPending={importPayroll.isPending}
              onPost={() => void post(index)}
            />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PayrollPreview({ item, isPending, onPost }: { item: PreviewItem; isPending: boolean; onPost: () => void }) {
  const { payroll, preview, error, done } = item;
  const isChange = preview?.action === 'needs_confirm';
  const isKnown = done || preview?.action === 'unchanged';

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
        {isKnown && <p className="text-[13px] text-muted-foreground">This payroll is in the books. There is no change.</p>}
        {isChange && !done && (
          <div className="space-y-1">
            <p className="text-[14px] font-medium text-foreground">This payroll is already in the books. The file is different:</p>
            <ul className="text-[13px] text-foreground space-y-1">
              {preview.changes.map((change) => (
                <li key={`${change.department}-${change.field}`}>
                  {change.department}, {fieldLabel(change.field)}: {formatCurrency(change.old)} → {formatCurrency(change.new)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!isKnown && preview?.lines && (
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
                {preview.lines.map((line) => (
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
        )}
        {!isKnown && preview && (
          <div className="flex justify-end">
            <Button
              onClick={onPost}
              disabled={isPending}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              {isChange ? 'Replace the entry' : 'Post payroll'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
