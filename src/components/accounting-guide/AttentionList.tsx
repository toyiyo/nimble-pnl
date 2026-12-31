import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';

import { CircleCheck } from 'lucide-react';

import type { AttentionItem } from '@/lib/accounting/setupSteps';

import { HELP_TEXT, SECTION_TITLE } from './styles';

export function AttentionList({ items }: Readonly<{ items: readonly AttentionItem[] }>) {
  return (
    <section aria-labelledby="attention-title" className="space-y-3">
      <div>
        <h2 id="attention-title" className={SECTION_TITLE}>This month</h2>
        <p className={HELP_TEXT}>What needs you now.</p>
      </div>
      {items.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-border/40 p-4 text-[14px] text-foreground">
          <CircleCheck className="h-5 w-5 shrink-0 text-success-strong" aria-hidden="true" />
          Nothing waits for you.
        </p>
      ) : (
        <ul className="divide-y divide-border/40 rounded-xl border border-border/40 bg-background">
          {items.map((item) => (
            <li key={item.id} data-testid={`attention-${item.id}`} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-[14px] font-medium text-foreground">{item.text}</h3>
                <p className={HELP_TEXT}>{item.why}</p>
              </div>
              <Button asChild variant="outline" className="h-9 shrink-0 self-start rounded-lg text-[13px] sm:self-center">
                <Link to={item.path}>{item.button}</Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
