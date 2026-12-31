import { Button } from '@/components/ui/button';

import { HELP_TEXT } from './styles';

/** One section did not load. The other sections stay on the page. */
export function SectionError({ text, error, onRetry }: Readonly<{ text: string; error: Error; onRetry: () => void }>) {
  return (
    <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 space-y-2">
      <p className="text-[14px] font-medium text-foreground">{text}</p>
      <p className={HELP_TEXT}>{error.message}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
    </div>
  );
}
