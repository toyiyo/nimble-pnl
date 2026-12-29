import { useState } from 'react';
import { Link } from 'react-router-dom';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

import { ChevronDown, CircleHelp } from 'lucide-react';

import { PAGE_TEXTS, type AccountingPage, type PageText } from '@/lib/accounting/pagePurpose';

/** A display choice, not business data. */
const storageKey = (page: string) => `page-purpose-closed:${page}`;

function wasClosed(page: string): boolean {
  try {
    return localStorage.getItem(storageKey(page)) === 'true';
  } catch {
    return false; // The browser can refuse the storage.
  }
}

function keepChoice(page: string, isOpen: boolean) {
  try {
    if (isOpen) localStorage.removeItem(storageKey(page));
    else localStorage.setItem(storageKey(page), 'true');
  } catch {
    // The box still opens and closes. The browser only forgets the choice.
  }
}

/** "What is this page for?", with one example, the words of the page and the help article. */
export function PagePurpose({ page, className = '' }: Readonly<{ page: AccountingPage; className?: string }>) {
  const [isOpen, setIsOpen] = useState(() => !wasClosed(page));
  const text: PageText = PAGE_TEXTS[page];

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        keepChoice(page, open);
      }}
      className={`rounded-xl border border-border/40 bg-muted/30 ${className}`}
    >
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-[13px] font-semibold text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border">
        <CircleHelp className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        What is this page for?
        <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 px-4 pb-4">
        <p className="text-[14px] text-foreground">{text.purpose}</p>
        <p className="text-[13px] text-muted-foreground">
          <span className="font-medium text-foreground">Example: </span>
          {text.example}
        </p>
        {text.words && (
          <dl className="grid gap-x-6 gap-y-1 text-[13px] text-muted-foreground sm:grid-cols-2">
            {text.words.map(({ word, meaning }) => (
              <div key={word}>
                <dt className="inline font-medium text-foreground">{word}: </dt>
                <dd className="inline">{meaning}</dd>
              </div>
            ))}
          </dl>
        )}
        <Link to={`/help/${text.article}`} className="inline-block text-[13px] font-medium text-foreground underline underline-offset-2">
          Read the guide for this page
        </Link>
      </CollapsibleContent>
    </Collapsible>
  );
}
