import type { ReactNode } from 'react';

import { Input } from '@/components/ui/input';

import { cn } from '@/lib/utils';

/** The lists show this number of rows. The search finds the other rows. */
export const MAX_ROWS = 75;
export const SEARCH_DELAY_MS = 300;

interface SearchListProps {
  intro?: string;
  search: string;
  onSearch: (value: string) => void;
  placeholder: string;
  count: number;
  maxRows?: number;
  children: ReactNode;
}

export function SearchList({ intro, search, onSearch, placeholder, count, maxRows = MAX_ROWS, children }: SearchListProps) {
  return (
    <div className="space-y-4">
      {intro && <p className="text-[13px] text-muted-foreground">{intro}</p>}
      <Input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
      />
      {children}
      {count >= maxRows && (
        <p className="text-[13px] text-muted-foreground">The list shows the first {maxRows} rows. Use the search to find more.</p>
      )}
    </div>
  );
}

interface SourceRowProps {
  title: string;
  detail?: string;
  /** Put the controls below the title. */
  stacked?: boolean;
  children: ReactNode;
}

export function SourceRow({ title, detail, stacked = false, children }: SourceRowProps) {
  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border border-border/40 bg-background p-3',
        !stacked && 'sm:flex-row sm:items-center sm:justify-between',
      )}
    >
      <div className="min-w-0">
        <p className="break-words text-[14px] font-medium text-foreground">{title}</p>
        {detail && <p className="break-words text-[13px] text-muted-foreground">{detail}</p>}
      </div>
      {children}
    </li>
  );
}
