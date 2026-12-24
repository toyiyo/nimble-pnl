import { memo, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ReportState } from '@/components/tax-package/ReportState';
import { inputClass } from '@/components/tax-package/shared';
import { ReportTable } from '@/components/tax-package/ReportTable';
import type { TaxLineStatus, useTaxLineDrafts } from '@/hooks/useTaxLineDrafts';
import { useTaxReport, type TaxLineValues, type TaxPeriod } from '@/hooks/useTaxPackage';
import type { ReportRow } from '@/lib/taxPackage/types';

type Drafts = ReturnType<typeof useTaxLineDrafts>;

const FIELDS = [
  { key: 'tax_form', name: 'Form', maxLength: 100 },
  { key: 'tax_line', name: 'Tax line', maxLength: 200 },
  { key: 'note', name: 'Note', maxLength: 1000 },
] as const;

const STATUS_TEXT: Record<TaxLineStatus, string> = {
  saving: 'The save runs',
  saved: 'Saved',
  error: 'Not saved. Your text is still here.',
};

const storedValues = (row: ReportRow): TaxLineValues => ({
  tax_line: String(row.tax_line ?? ''), tax_form: String(row.tax_form ?? ''), note: String(row.note ?? ''),
});

interface RowProps {
  row: ReportRow;
  draft: TaxLineValues | undefined;
  status: TaxLineStatus | undefined;
  onChange: Drafts['change'];
  onSave: Drafts['saveDraft'];
  onDiscard: Drafts['discard'];
}

const TaxLineRow = memo(function TaxLineRow({ row, draft, status, onChange, onSave, onDiscard }: RowProps) {
  const id = String(row.account_id);
  const account = `${row.account_code} ${row.account_name}`;
  const values = draft ?? storedValues(row);
  const needsLine = !!draft && !values.tax_line.trim() && !row.tax_line && !!(values.tax_form.trim() || values.note.trim());
  const message = needsLine ? 'Type a tax line to save.' : status ? STATUS_TEXT[status] : '';
  return (
    <li className="grid grid-cols-1 gap-2 px-4 py-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)] md:items-start">
      <div className="min-w-0">
        <p className="truncate text-[14px] font-medium text-foreground">{account}</p>
        <p id={`tax-status-${id}`} className={`text-[12px] ${status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{message}</p>
        {status === 'error' && (
          <Button variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => void onSave(id)}>Try again</Button>
        )}
      </div>
      {FIELDS.map((field) => (
        <Input
          key={field.key}
          aria-label={`${field.name} for ${account}`}
          aria-describedby={`tax-status-${id}`}
          aria-invalid={status === 'error'}
          placeholder={field.name}
          maxLength={field.maxLength}
          value={values[field.key]}
          onChange={(event) => onChange(id, storedValues(row), { [field.key]: event.target.value })}
          onBlur={() => void onSave(id)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void onSave(id);
            if (event.key === 'Escape') onDiscard(id);
          }}
          className={inputClass}
        />
      ))}
    </li>
  );
});

interface TaxLinesTabProps {
  restaurantId: string;
  period: TaxPeriod;
  canEdit: boolean;
  drafts: Drafts;
}

export function TaxLinesTab({ restaurantId, period, canEdit, drafts }: TaxLinesTabProps) {
  const { data, isLoading, error, refetch } = useTaxReport(restaurantId, 'tax_lines', period);
  // The report puts accounts with no line first. The editor keeps the account
  // order, so a row does not move after a save.
  const accounts = useMemo(
    () => (data ?? []).filter((row) => row.line_type === 'account')
      .sort((a, b) => String(a.account_code).localeCompare(String(b.account_code))),
    [data],
  );
  const missing = accounts.filter((row) => !row.tax_line).length;

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        The tax preparer sets the tax return line of each account. The app does not suggest a line.
      </p>
      <ReportState isLoading={isLoading} error={data ? null : error} isEmpty={!accounts.length} emptyText="No accounts with a balance in this period." onRetry={() => refetch()}>
        <p role="status" className="text-[13px] font-medium text-foreground">
          {missing === 0 ? 'Each account has a tax line.' : `${missing} of ${accounts.length} accounts have no tax line.`}
        </p>
        {canEdit && (
          <ul aria-label="Tax line of each account" className="divide-y divide-border/40 rounded-xl border border-border/40">
            {accounts.map((row) => {
              const id = String(row.account_id);
              return (
                <TaxLineRow
                  key={id}
                  row={row}
                  draft={drafts.drafts[id]}
                  status={drafts.status[id]}
                  onChange={drafts.change}
                  onSave={drafts.saveDraft}
                  onDiscard={drafts.discard}
                />
              );
            })}
          </ul>
        )}
        <h2 className="text-[14px] font-medium text-foreground">Balances for each tax line</h2>
        <ReportTable section="tax_lines" rows={data ?? []} />
      </ReportState>
    </div>
  );
}
