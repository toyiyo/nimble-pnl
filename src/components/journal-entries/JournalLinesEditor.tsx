import { memo, useCallback, useEffect, useRef } from 'react';

import { SearchableAccountSelector } from '@/components/banking/SearchableAccountSelector';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { Plus, Trash2 } from 'lucide-react';

import { draftTotals, formatCents, newDraftLine, type DraftLine } from '@/lib/journalEntryDraft';
import { cn } from '@/lib/utils';

import { inputClass } from './styles';

interface JournalLinesEditorProps {
  lines: DraftLine[];
  onChange: (lines: DraftLine[]) => void;
}

const grid = 'grid grid-cols-2 md:grid-cols-[minmax(0,1.6fr)_7.5rem_7.5rem_minmax(0,1fr)_2.25rem] gap-2';
const FIELDS = [
  { key: 'debit', label: 'debit', placeholder: 'Debit', numeric: true },
  { key: 'credit', label: 'credit', placeholder: 'Credit', numeric: true },
  { key: 'note', label: 'note', placeholder: 'Note', numeric: false },
] as const;

interface LineRowProps {
  line: DraftLine;
  number: number;
  canDelete: boolean;
  onUpdate: (id: string, change: Partial<DraftLine>) => void;
  onDelete: (id: string) => void;
}

/** Each row has its own account list, so a key press must not render the other rows. */
const LineRow = memo(function LineRow({ line, number, canDelete, onUpdate, onDelete }: LineRowProps) {
  return (
    <div className={grid} role="group" aria-label={`Line ${number}`}>
      <div className="col-span-2 md:col-span-1 min-w-0">
        <SearchableAccountSelector
          value={line.accountId || undefined}
          onValueChange={(accountId) => onUpdate(line.id, { accountId })}
          triggerAriaLabel={`Line ${number} account`}
          triggerClassName={cn(inputClass, 'overflow-hidden')}
        />
      </div>
      {FIELDS.map(({ key, label, placeholder, numeric }) => (
        <Input
          key={key}
          value={line[key]}
          onChange={(event) => onUpdate(line.id, { [key]: event.target.value })}
          aria-label={`Line ${number} ${label}`}
          placeholder={placeholder}
          inputMode={numeric ? 'decimal' : 'text'}
          maxLength={numeric ? 20 : 500}
          className={cn(inputClass, numeric && 'text-right tabular-nums')}
        />
      ))}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-10 w-9 justify-self-end text-muted-foreground hover:text-destructive"
        aria-label={`Delete line ${number}`}
        disabled={!canDelete}
        onClick={() => onDelete(line.id)}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
});

export function JournalLinesEditor({ lines, onChange }: Readonly<JournalLinesEditorProps>) {
  const { debit, credit, difference } = draftTotals(lines);
  // The callbacks stay the same, and they read the lines of the last render.
  const latest = useRef({ lines, onChange });
  useEffect(() => {
    latest.current = { lines, onChange };
  });
  const update = useCallback((id: string, change: Partial<DraftLine>) => {
    const { lines: current, onChange: emit } = latest.current;
    emit(current.map((line) => (line.id === id ? { ...line, ...change } : line)));
  }, []);
  const remove = useCallback((id: string) => {
    const { lines: current, onChange: emit } = latest.current;
    emit(current.filter((line) => line.id !== id));
  }, []);

  return (
    <div className="space-y-3">
      <div className="space-y-4 md:space-y-2">
        {lines.map((line, index) => (
          <LineRow key={line.id} line={line} number={index + 1} canDelete={lines.length > 2} onUpdate={update} onDelete={remove} />
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...lines, newDraftLine()])}>
          <Plus className="h-4 w-4 mr-1.5" /> Add line
        </Button>
        <p className="text-[13px] tabular-nums text-muted-foreground" aria-live="polite">
          Debits <span className="font-medium text-foreground">{formatCents(debit)}</span>
          {' · '}Credits <span className="font-medium text-foreground">{formatCents(credit)}</span>
          {difference !== 0 && <> · <span className="font-medium text-destructive">Difference {formatCents(Math.abs(difference))}</span></>}
          {difference === 0 && debit > 0 && <> · <span className="text-foreground">Balanced</span></>}
        </p>
      </div>
    </div>
  );
}
