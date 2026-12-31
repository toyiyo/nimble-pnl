import { Link } from 'react-router-dom';

import { ChevronRight } from 'lucide-react';

import type { NavGroup } from '@/components/AppSidebar.nav';
import { EXTRA_VIEWS, pageText } from '@/lib/accounting/pagePurpose';

import { HELP_TEXT, SECTION_TITLE } from './styles';

interface Entry {
  path: string;
  label: string;
  summary: string;
}

/** Each page of the menu, and after it the views that have no menu entry. */
function entriesOf(group: NavGroup): Entry[] {
  return group.items.flatMap(({ path, label }) => [
    { path, label, summary: pageText(path)?.summary ?? '' },
    ...EXTRA_VIEWS.filter((view) => view.page === path),
  ]);
}

export function PageDirectory({ groups }: Readonly<{ groups: readonly NavGroup[] }>) {
  return (
    <section aria-labelledby="directory-title" className="space-y-3">
      <div>
        <h2 id="directory-title" className={SECTION_TITLE}>All accounting pages</h2>
        <p className={HELP_TEXT}>The menu has the same groups.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {groups.map((group) => (
          <nav key={group.label} aria-label={group.label} className="overflow-hidden rounded-xl border border-border/40 bg-background">
            <h3 className="border-b border-border/40 bg-muted/50 px-4 py-3 text-[13px] font-semibold text-foreground">{group.label}</h3>
            <ul className="divide-y divide-border/40">
              {entriesOf(group).map(({ path, label, summary }) => (
                <li key={path}>
                  <Link to={path} className="group flex items-center gap-2 px-4 py-3 transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium text-foreground">{label}</span>{' '}
                      <span className={`block ${HELP_TEXT}`}>{summary}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
    </section>
  );
}
