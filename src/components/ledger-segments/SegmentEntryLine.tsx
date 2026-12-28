import { Button } from '@/components/ui/button';

interface SegmentEntryLineProps {
  hasFailed: boolean;
  onOpen: () => void;
  onRetry: () => void;
}

/** The way in for a restaurant with no names. A restaurant with one brand can ignore this line. */
export function SegmentEntryLine({ hasFailed, onOpen, onRetry }: SegmentEntryLineProps) {
  const link = 'h-auto whitespace-normal p-0 text-left text-[13px] font-medium text-foreground underline underline-offset-4';
  if (hasFailed) {
    return (
      <p role="alert" className="mt-4 text-[13px] text-muted-foreground">
        Could not check for a report by brand. <Button variant="link" onClick={onRetry} className={link}>Try again</Button>
      </p>
    );
  }
  return (
    <p className="mt-4 text-[13px] text-muted-foreground">
      Do you have more than one brand, location or department?{' '}
      <Button variant="link" onClick={onOpen} className={link}>See a profit and loss for each</Button>
    </p>
  );
}
