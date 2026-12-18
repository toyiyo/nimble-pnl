import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { Users } from 'lucide-react';

import type { PosLinkInput } from '@/hooks/useCommissions';

import { buildLinkChange, validateStartsOn, type PendingLinkChange } from '@/lib/commissions/peopleTab';

interface LinkChangeDialogProps {
  change: PendingLinkChange;
  /** The restaurant business date of today. The date input starts on it. */
  today: string;
  saving: boolean;
  onSave: (link: PosLinkInput) => void;
  onClose: () => void;
}

/**
 * The small "Starts on" dialog of the People tab (D9, U9).
 * A change to a saved match adds a new link version from the picked date.
 */
export function LinkChangeDialog({ change, today, saving, onSave, onClose }: Readonly<LinkChangeDialogProps>) {
  const [startsOn, setStartsOn] = useState(today);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const problem = validateStartsOn(startsOn, change.currentFrom);
    setError(problem);
    if (problem) return;
    onSave(buildLinkChange(change, startsOn));
  };

  const describedBy = ['link-change-note', error && 'link-change-error'].filter(Boolean).join(' ');

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-md max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <Users className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">Change match</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                A new setting for {change.name} from this date.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate>
          <div className="px-6 py-5 space-y-1.5">
            <Label
              htmlFor="link-change-date"
              className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider"
            >
              Starts on
            </Label>
            <Input
              id="link-change-date"
              type="date"
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
              className="h-10 w-[180px] text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
            />
            <p id="link-change-note" className="text-[13px] text-muted-foreground">
              Sales before this date keep the old setting.
            </p>
            {error && (
              <p id="link-change-error" className="text-[13px] text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="px-6 pb-6 gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              disabled={saving}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
