import type { ReactNode } from 'react';

/** h4: the panel is inside a setup step, which has an h3. */
export type PanelHeading = 'h2' | 'h4';

interface PanelProps {
  title: string;
  heading?: PanelHeading;
  action?: ReactNode;
  children: ReactNode;
}

export function Panel({ title, heading: Heading = 'h2', action, children }: Readonly<PanelProps>) {
  return (
    <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border/40 bg-muted/50">
        <Heading className="text-[13px] font-semibold text-foreground">{title}</Heading>
        {action}
      </div>
      {children}
    </section>
  );
}
