import { Button } from '@/components/ui/button';

interface LoadErrorRetryProps {
  /** The alert text, for example "The POS names could not load." */
  message: string;
  onRetry: () => void;
}

/** The error state of a commissions section: the alert text and "Try again". */
export function LoadErrorRetry({ message, onRetry }: Readonly<LoadErrorRetryProps>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted-foreground">
      <p role="alert">{message}</p>
      <Button
        type="button"
        variant="ghost"
        onClick={onRetry}
        className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
      >
        Try again
      </Button>
    </div>
  );
}
