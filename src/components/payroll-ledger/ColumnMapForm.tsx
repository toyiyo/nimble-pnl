import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import {
  canRepeat, COLUMN_USES, TYPED_DATES, columnLabel, type ColumnUse, type ColumnUses, type FixedDates,
} from '@/lib/payrollImport/payrollJournal';

import { INPUT_CLASS, LABEL_CLASS, PRIMARY_CLASS } from './styles';

interface ColumnMapFormProps {
  header: string[];
  uses: ColumnUses;
  dates: FixedDates;
  missing: ColumnUse[];
  onRead: (uses: ColumnUses, dates: FixedDates) => void;
}

const NOT_USED = 'none';

/** The person says what each column holds. The file and this form stay in the browser. */
export function ColumnMapForm({ header, uses: firstUses, dates: firstDates, missing, onRead }: ColumnMapFormProps) {
  const [uses, setUses] = useState(firstUses);
  const [dates, setDates] = useState(firstDates);

  const handleUse = (column: number, use: string) => setUses((current) => {
    const next = { ...current };
    delete next[column];
    if (use === NOT_USED) return next;
    // Only one column can hold a date, a period, a run type or a department.
    if (!canRepeat(use as ColumnUse)) {
      for (const key of Object.keys(next).map(Number)) if (next[key] === use) delete next[key];
    }
    return { ...next, [column]: use as ColumnUse };
  });

  const inFile = new Set(Object.values(uses));
  const typedDates = TYPED_DATES.filter((field) => !inFile.has(field) && (field === 'check_date' || !inFile.has('period')));

  return (
    <section aria-labelledby="column-map" className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 id="column-map" className="text-[13px] font-semibold text-foreground">Select the columns</h3>
        {missing.length > 0 && (
          <p role="alert" className="text-[13px] text-foreground">
            The import did not find: {missing.map(columnLabel).join(', ')}.
          </p>
        )}
        <p className="text-[13px] text-muted-foreground">
          Say what each column holds. Two amount columns with the same use add up. A date or a department has one column. If the file has only the gross pay, select
          &quot;{columnLabel('other')}&quot; for it.
        </p>
      </div>
      <div className="p-4 space-y-4">
        <ul className="space-y-3">
          {header.map((name, column) => (
            // The position is the identity of a column. Two columns can have the same name.
            <li key={`${column}-${name}`} className="grid grid-cols-1 sm:grid-cols-2 sm:items-center gap-1.5 sm:gap-3">
              <Label htmlFor={`column-map-${column}`} className="text-[14px] text-foreground break-words">
                {name || `Column ${column + 1}`}
              </Label>
              <Select value={uses[column] ?? NOT_USED} onValueChange={(use) => handleUse(column, use)}>
                <SelectTrigger id={`column-map-${column}`} className={INPUT_CLASS}><SelectValue /></SelectTrigger>
                <SelectContent className="ph-no-capture">
                  <SelectItem value={NOT_USED}>Not used</SelectItem>
                  {COLUMN_USES.map((use) => <SelectItem key={use} value={use}>{columnLabel(use)}</SelectItem>)}
                </SelectContent>
              </Select>
            </li>
          ))}
        </ul>
        {typedDates.length > 0 && (
          <div className="space-y-3">
            <p className="text-[13px] text-muted-foreground">No column holds these dates. Type them for the full file.</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {typedDates.map((field) => (
                <div key={field} className="space-y-1.5">
                  <Label htmlFor={`column-date-${field}`} className={LABEL_CLASS}>{columnLabel(field)}</Label>
                  <Input
                    id={`column-date-${field}`}
                    type="date"
                    value={dates[field] ?? ''}
                    onChange={(event) => setDates((current) => ({ ...current, [field]: event.target.value }))}
                    className={INPUT_CLASS}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="flex justify-end">
          <Button
            onClick={() => onRead(uses, Object.fromEntries(typedDates.map((field) => [field, dates[field]])))}
            className={PRIMARY_CLASS}
          >
            Read the file again
          </Button>
        </div>
      </div>
    </section>
  );
}
