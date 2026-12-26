import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

interface ReasonFormProps {
  confirmLabel: string;
  isPending: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}

/** A written reason for an action that goes to the ledger history. */
export function ReasonForm({ confirmLabel, isPending, onConfirm, onCancel }: Readonly<ReasonFormProps>) {
  const id = useId();
  const [reason, setReason] = useState('');
  return (
    <form
      className="space-y-3 rounded-xl border border-border/40 bg-muted/30 p-4"
      onSubmit={(event) => { event.preventDefault(); onConfirm(reason.trim()); }}
    >
      <Label htmlFor={id} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Reason</Label>
      <Textarea
        id={id}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        className="text-[14px] bg-background border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground">Cancel</Button>
        <Button type="submit" disabled={!reason.trim() || isPending} className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium">{confirmLabel}</Button>
      </div>
    </form>
  );
}
