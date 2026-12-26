// Text helpers that the shift-trade reminders and the punch reminders share.
//
// No Deno imports: the unit tests run this file in Node.

import { safeTz } from './timezone.ts';

export interface ReminderPush {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface ReminderEmail {
  subject: string;
  html: string;
}

/** The first word of the name, or "A teammate". */
export function firstName(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0];
  return first ? first : 'A teammate';
}

/**
 * The parts of a 12-hour clock time. Callers join the parts, because some ICU
 * versions put a narrow no-break space before "PM".
 */
export function clockParts(date: Date, tz: string): { hour: string; minute: string; period: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const period = (parts.find((p) => p.type === 'dayPeriod')?.value ?? '').toUpperCase();
  return { hour, minute, period };
}

/** "5–11 PM" or "10:30 AM–4 PM", in the restaurant time zone. */
export function formatTimeRange(start: Date, end: Date, tz: string | null): string {
  const zone = safeTz(tz);
  const a = clockParts(start, zone);
  const b = clockParts(end, zone);
  const aText = a.minute === '00' ? a.hour : `${a.hour}:${a.minute}`;
  const bText = b.minute === '00' ? b.hour : `${b.hour}:${b.minute}`;
  if (a.period === b.period) return `${aText}–${bText} ${b.period}`;
  return `${aText} ${a.period}–${bText} ${b.period}`;
}
