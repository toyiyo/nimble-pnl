import { useState } from 'react';

import { Undo2 } from 'lucide-react';

import { LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';

interface UndoEntryDialogProps {
  onOpenChange: (open: boolean) => void;
  /** What the user undoes, for example "Oven, Jan 2026". */
  item: string;
  /** A bank line keeps its own date. */
  hasBankLine?: boolean;
  onUndo: (reversalDate?: string) => Promise<unknown>;
  isSaving: boolean;
}

export function UndoEntryDialog({ onOpenChange, item, hasBankLine = false, onUndo, isSaving }: Readonly<UndoEntryDialogProps>) {
  const [date, setDate] = useState('');
  return (
    <LedgerDialog
      open onOpenChange={onOpenChange} icon={Undo2} title="Undo this entry?" description={item}
      submitLabel="Undo entry" canSubmit isSaving={isSaving}
      onSubmit={async () => {
        try {
          await onUndo(date || undefined);
          onOpenChange(false);
        } catch {
          // The mutation shows the message.
        }
      }}
    >
      <p className="text-[13px] text-muted-foreground">
        The books keep the entry and add a reversal.
        {hasBankLine && ' The bank line goes back to For Review. If its month is closed, open the month first.'}
      </p>
      {!hasBankLine && (
        <TextField
          id="undo-date" label="Reversal date" type="date" value={date} onChange={setDate}
          hint="Only if the month of the entry is closed. Empty uses the date of the entry."
        />
      )}
    </LedgerDialog>
  );
}
