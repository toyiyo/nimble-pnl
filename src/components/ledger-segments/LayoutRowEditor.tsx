import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

import { X } from 'lucide-react';

import type { SegmentAccount } from '@/hooks/useLedgerSegments';

import {
  LAYOUT_SECTIONS, LAYOUT_TOTALS, type LayoutRow, type LayoutRowType, type LayoutSection, type LayoutTotal,
} from '@/lib/accounting/exportLayout';

const ROW_TYPE_LABELS: Record<LayoutRowType, string> = {
  accounts: 'Accounts that you pick',
  section: 'All other accounts of a section',
  total: 'Total of the report',
  heading: 'Title',
  shares: 'Share of net sales',
  blank: 'Empty row',
};
const FIELD = 'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg';

function changeType(row: LayoutRow, type: LayoutRowType): LayoutRow {
  const base = { label: row.label || (type === 'blank' || type === 'section' || type === 'shares' ? undefined : 'New row'), code: row.code };
  switch (type) {
    case 'accounts': return { ...base, type, account_ids: [] };
    case 'section': return { ...base, type, section: 'sales' };
    case 'total': return { ...base, type, line_key: 'net_sales' };
    default: return { ...base, type };
  }
}

interface PickerProps {
  label: string;
  value: string;
  placeholder?: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
}

function Picker({ label, value, placeholder, options, onChange }: PickerProps) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className={FIELD}><SelectValue placeholder={placeholder ?? label} /></SelectTrigger>
      <SelectContent>
        {options.map(([key, name]) => <SelectItem key={key} value={key}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

interface LayoutRowEditorProps {
  row: LayoutRow;
  accounts: readonly SegmentAccount[];
  /** The accounts of all rows. An account can be in one row only. */
  usedAccounts: ReadonlySet<string>;
  onChange: (row: LayoutRow) => void;
}

export function LayoutRowEditor({ row, accounts, usedAccounts, onChange }: LayoutRowEditorProps) {
  const hasText = row.type === 'accounts' || row.type === 'total' || row.type === 'heading';
  const hasAmount = row.type === 'accounts' || row.type === 'total' || row.type === 'section';
  const free = accounts.filter((account) => !usedAccounts.has(account.id));

  return (
    <div className="grid gap-3 border-t border-border/40 bg-muted/30 p-3 sm:grid-cols-2">
      <Picker
        label="Row type" value={row.type} options={Object.entries(ROW_TYPE_LABELS)}
        onChange={(type) => onChange(changeType(row, type as LayoutRowType))}
      />
      {row.type === 'section' && (
        <Picker
          label="Section" value={row.section} options={Object.entries(LAYOUT_SECTIONS)}
          onChange={(section) => onChange({ ...row, section: section as LayoutSection })}
        />
      )}
      {row.type === 'total' && (
        <Picker
          label="Total" value={row.line_key} options={Object.entries(LAYOUT_TOTALS)}
          onChange={(lineKey) => onChange({ ...row, line_key: lineKey as LayoutTotal })}
        />
      )}
      {row.type === 'accounts' && (
        <Picker
          label="Add an account" value="" options={free.map((account) => [account.id, `${account.account_code} ${account.account_name}`] as const)}
          onChange={(id) => onChange({ ...row, account_ids: [...row.account_ids, id] })}
        />
      )}
      {hasText && (
        <>
          <Input
            aria-label="Label" placeholder="Label" maxLength={200} value={row.label ?? ''} className={FIELD}
            onChange={(event) => onChange({ ...row, label: event.target.value })}
          />
          <Input
            aria-label="Code" placeholder="Code (optional)" maxLength={50} value={row.code ?? ''} className={FIELD}
            onChange={(event) => onChange({ ...row, code: event.target.value || undefined })}
          />
        </>
      )}
      {row.type === 'accounts' && row.account_ids.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 sm:col-span-2">
          {row.account_ids.map((id) => {
            const name = accounts.find((account) => account.id === id)?.account_name ?? 'Unknown account';
            return (
              <li key={id} className="flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[13px] text-foreground">
                {name}
                <button
                  type="button" aria-label={`Take ${name} out of the row`} className="text-muted-foreground hover:text-foreground"
                  onClick={() => onChange({ ...row, account_ids: row.account_ids.filter((other) => other !== id) })}
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {hasAmount && (
        <Label className="flex items-center gap-2 text-[13px] text-muted-foreground sm:col-span-2">
          <Switch
            checked={row.negate ?? false} className="data-[state=checked]:bg-foreground"
            onCheckedChange={(negate) => onChange({ ...row, negate })}
          />
          Change the sign
        </Label>
      )}
    </div>
  );
}
