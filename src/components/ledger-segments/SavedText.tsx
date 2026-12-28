import { Check } from 'lucide-react';

interface SavedTextProps {
  mutation: { isPending: boolean; isSuccess: boolean; error: Error | null };
}

/** The state of the last save, next to the answers. A screen reader reads each change. */
export function SavedText({ mutation: { isPending, isSuccess, error } }: SavedTextProps) {
  return (
    <div aria-live="polite" className="min-h-5 text-[13px] text-muted-foreground">
      {isPending && 'The answer saves…'}
      {!isPending && error && <span className="text-destructive">Could not save: {error.message}</span>}
      {!isPending && isSuccess && <span className="flex items-center gap-1"><Check className="h-4 w-4" aria-hidden />Saved</span>}
    </div>
  );
}
