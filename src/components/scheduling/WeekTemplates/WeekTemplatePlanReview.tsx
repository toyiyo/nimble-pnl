import { AlertTriangle, ChevronRight, Info } from 'lucide-react';

import type { FlagView, SkipReason, WeekPlan } from '@/lib/schedulePlanTemplates';

import { planChangeCount } from '@/lib/schedulePlanTemplates';
import { formatLocalHHMMInTz } from '@/lib/shiftInterval';

/** The maximum rows in one disclosure. So no list needs virtualization. */
const REVIEW_LIST_LIMIT = 10;
const NOTIFY_NAME_LIMIT = 5;

const SKIP_TEXT: Record<SkipReason, string> = {
  employee_inactive: 'The employee is not active',
  locked: 'The shift is locked',
  has_punch: 'The shift has a time punch',
  in_trade: 'The shift is in a trade',
  overlaps_existing_shift: 'The employee has a shift at that time',
  time_off: 'The employee has approved time off',
  dst_no_length: 'The time does not exist on the clock change day',
};

const FLAG_TEXT: Record<keyof WeekPlan['flags'], (n: number) => string> = {
  edited_after_apply: (n) => `${plural(n, 'shift')} changed by hand after the last apply.`,
  time_off_cover: (n) => `${plural(n, 'shift')} on a day with approved time off.`,
  deleted_day: (n) => `${plural(n, 'shift')} deleted by hand after the last apply ${n === 1 ? 'comes' : 'come'} back.`,
};

function plural(n: number, word: string): string {
  return `${n} ${n === 1 ? word : `${word}s`}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A restaurant-local `YYYY-MM-DD` as "Mon, Dec 21". The date has no zone, so UTC math is exact. */
function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${weekday}, ${MONTHS[m - 1]} ${d}`;
}

function rowText(row: FlagView, tz: string): string {
  const start = formatLocalHHMMInTz(row.start_time, tz);
  const end = formatLocalHHMMInTz(row.end_time, tz);
  return `${row.employee_name}, ${formatDay(row.day)}, ${start}–${end}`;
}

function LimitedList({ items }: Readonly<{ items: string[] }>) {
  const shown = items.slice(0, REVIEW_LIST_LIMIT);
  const more = items.length - shown.length;
  return (
    <ul className="mt-2 space-y-1 pl-6">
      {shown.map((text, i) => (
        // The rows can repeat (one employee, two shifts on a day), so the index is part of the key.
        <li key={`${i}-${text}`} className="text-[13px] text-muted-foreground">{text}</li>
      ))}
      {more > 0 && <li className="text-[13px] text-muted-foreground">and {more} more</li>}
    </ul>
  );
}

function ReviewLine({ icon, text, items }: Readonly<{ icon: 'warn' | 'info'; text: string; items?: string[] }>) {
  const Icon = icon === 'warn' ? AlertTriangle : Info;
  const label = (
    <span className="flex items-start gap-2 text-[13px] text-foreground">
      <Icon className="h-4 w-4 shrink-0 mt-0.5 text-foreground" aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
  if (!items?.length) return <li>{label}</li>;
  return (
    <li>
      <details className="group">
        <summary className="flex items-start justify-between gap-2 cursor-pointer list-none rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border [&::-webkit-details-marker]:hidden">
          {label}
          <ChevronRight
            className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
        </summary>
        <LimitedList items={items} />
      </details>
    </li>
  );
}

interface WeekTemplatePlanReviewProps {
  plan: WeekPlan;
  /** Restaurant IANA time zone, for the shift times. */
  tz: string;
}

/** The review content of a template apply plan (design 3.4). */
export function WeekTemplatePlanReview({ plan, tz }: Readonly<WeekTemplatePlanReviewProps>) {
  const counts = [
    { label: 'Add', n: plan.add.length },
    { label: 'Change', n: plan.change.length },
    { label: 'Delete', n: plan.delete.length },
    { label: 'Skip', n: plan.skip.length },
  ].filter((c) => c.n > 0);
  const empty = planChangeCount(plan) === 0;
  const tradeCount = plan.add.filter((a) => a.post_for_trade).length;
  const flagKeys = (Object.keys(FLAG_TEXT) as Array<keyof WeekPlan['flags']>).filter((k) => plan.flags[k].length > 0);

  const skipReasons = new Map<SkipReason, string[]>();
  for (const s of plan.skip) {
    const rows = skipReasons.get(s.reason) ?? [];
    rows.push(`${s.employee_name}, ${formatDay(s.day)}`);
    skipReasons.set(s.reason, rows);
  }

  const notifyNames = plan.notify.slice(0, NOTIFY_NAME_LIMIT).map((n) => n.employee_name);
  const notifyMore = plan.notify.length - notifyNames.length;

  return (
    <div className="space-y-4">
      <div aria-live="polite" className="space-y-2">
        {empty ? (
          <p className="text-[14px] font-medium text-foreground">
            {plan.skip.length > 0 ? 'No changes to apply.' : 'This week already matches the template.'}
          </p>
        ) : null}
        {counts.length > 0 && (
          <ul className="grid grid-cols-2 gap-2">
            {counts.map((c) => (
              <li
                key={c.label}
                className="flex items-center justify-between p-3 rounded-lg bg-muted/30 border border-border/40"
              >
                <span className="text-[13px] text-muted-foreground">{c.label}</span>
                <span className="text-[14px] font-semibold text-foreground">{c.n}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ul className="space-y-2">
        {flagKeys.map((k) => (
          <ReviewLine
            key={k}
            icon="warn"
            text={FLAG_TEXT[k](plan.flags[k].length)}
            items={plan.flags[k].map((row) => rowText(row, tz))}
          />
        ))}
        {plan.last_apply === null && <ReviewLine icon="info" text="First apply of this week." />}
        {tradeCount > 0 && (
          <ReviewLine
            icon="info"
            text={`${tradeCount === 1 ? '1 shift is' : `${tradeCount} shifts are`} posted for trade.`}
          />
        )}
        {plan.notify.length > 0 && (
          <ReviewLine
            icon="info"
            text={`${plural(plan.notify.length, 'employee')} ${plan.notify.length === 1 ? 'gets' : 'get'} a message when you publish: ${notifyNames.join(', ')}${
              notifyMore > 0 ? ` and ${notifyMore} more` : ''
            }. They see the new times now.`}
          />
        )}
        <ReviewLine icon="info" text="Holiday hours are not checked." />
        {[...skipReasons.entries()].map(([reason, rows]) => (
          <ReviewLine key={reason} icon="info" text={`Skip ${rows.length}: ${SKIP_TEXT[reason]}.`} items={rows} />
        ))}
      </ul>
    </div>
  );
}
