import type { MouseEvent } from 'react';

import { Button } from '@/components/ui/button';

import { Goal, Plus } from 'lucide-react';

const POINTS = [
  'Pick the menu items that you want to sell more of.',
  'Set a weekly or monthly target, in units or as a share of all units.',
  'See your progress and pace each day, from your POS sales.',
];

interface GoalsIntroProps {
  canManage: boolean;
  /** Gets the click event, so the page can send focus back to the button. */
  onCreate: (event: MouseEvent<HTMLButtonElement>) => void;
}

/** First-use state of the Goals page (design 8.3, state 5). */
export function GoalsIntro({ canManage, onCreate }: GoalsIntroProps) {
  return (
    <section
      aria-labelledby="goals-intro-title"
      className="rounded-xl border border-border/40 bg-muted/30 p-6 space-y-5"
    >
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
          <Goal className="h-5 w-5 text-foreground" aria-hidden="true" />
        </div>
        <h2 id="goals-intro-title" className="text-[17px] font-semibold text-foreground">
          Set sales goals for your menu items
        </h2>
      </div>

      <ul className="space-y-2 list-disc pl-5 text-[14px] text-foreground">
        {POINTS.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>

      <div className="max-w-sm p-4 rounded-xl border border-border/40 bg-background space-y-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[14px] font-medium text-foreground">Waffle bowls</span>
          <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">Example</span>
        </div>
        <p className="text-[13px] text-muted-foreground">640 of 1,000 this month</p>
        <div className="h-2 rounded-full bg-muted overflow-hidden" aria-hidden="true">
          <div className="h-full w-[64%] bg-foreground" />
        </div>
      </div>

      {canManage ? (
        <Button
          onClick={onCreate}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Create your first goal
        </Button>
      ) : (
        <p className="text-[13px] text-muted-foreground">Ask someone who manages goals to set one.</p>
      )}
    </section>
  );
}
