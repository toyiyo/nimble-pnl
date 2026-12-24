import { cn } from '@/lib/utils';
import { formatCurrency } from '@/utils/pdfExport';

interface LineRowProps {
  lineKey: string;
  code: string | null;
  name: string;
  isActive: boolean | null;
  /** One amount, or a debit and a credit. NULL shows a dash. */
  amounts: (number | null)[];
  /** The names of the amounts, for a screen reader. */
  amountNames?: string[];
  percent?: string;
  variant?: 'account' | 'total' | 'highlight';
  /** An account row opens its general ledger lines. */
  onOpen?: () => void;
}

export function LineRow({ lineKey, code, name, isActive, amounts, amountNames, percent, variant = 'account', onOpen }: LineRowProps) {
  const content = (
    <>
      <span className="flex items-center gap-3 min-w-0">
        {code && <span className="text-[12px] font-mono text-muted-foreground shrink-0">{code}</span>}
        <span className="min-w-0 break-words">{name}</span>
        {isActive === false && (
          <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground shrink-0">Inactive</span>
        )}
      </span>
      <span className="flex items-center gap-2 sm:gap-4 shrink-0 tabular-nums">
        {amounts.map((amount, i) => (
          <span key={i === 0 ? 'first' : 'second'} className={cn('text-right', amounts.length > 1 && 'w-20 sm:w-32', amount !== null && amount < 0 && 'text-destructive')}>
            {amountNames && <span className="sr-only">{amountNames[i]} </span>}
            {amount === null ? '—' : formatCurrency(amount)}
          </span>
        ))}
        {percent !== undefined && <span className="hidden sm:inline text-[12px] text-muted-foreground w-14 text-right">{percent}</span>}
      </span>
    </>
  );
  const spoken = amounts
    .map((a, i) => (a === null ? null : [amountNames?.[i], formatCurrency(a)].filter(Boolean).join(' ')))
    .filter(Boolean).join(', ');
  const className = cn(
    'flex w-full items-center justify-between gap-3 px-3 py-2 text-[14px] text-left',
    variant === 'account' && 'rounded-lg text-foreground',
    variant === 'total' && 'border-t border-border/40 font-semibold text-foreground',
    variant === 'highlight' && 'rounded-lg bg-muted/50 font-semibold text-foreground',
  );
  if (!onOpen) return <div data-testid={`line-${lineKey}`} className={className}>{content}</div>;
  return (
    <button
      type="button"
      data-testid={`line-${lineKey}`}
      className={cn(className, 'hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring')}
      onClick={onOpen}
      aria-label={`${code} ${name}${isActive === false ? ', inactive' : ''}, ${spoken}. Open the ledger lines`}
    >
      {content}
    </button>
  );
}
