// Push and email text for the punch reminders.
//
// The design gives the exact titles, bodies and buttons (section 3).
// All times use the restaurant time zone.
//
// No Deno imports: the unit tests run this file in Node.

import { generateEmailTemplate } from './emailTemplates.ts';
import { plural } from './plural.ts';
import {
  firstName,
  formatTimeRange,
  type ReminderEmail,
  type ReminderPush,
} from './shiftTradeReminderContent.ts';
import { safeTz } from './timezone.ts';

export type PunchReminderKind = 'clock_in_employee' | 'clock_in_manager' | 'clock_out_employee';

export interface PunchReminderInput {
  kind: PunchReminderKind;
  shiftId: string;
  employeeName: string | null;
  restaurantName: string | null;
  startTime: string;
  endTime: string;
  timezone: string | null;
  hasOldOpenPunch: boolean;
  /** Minutes from the shift start. Only the manager text shows it. */
  minutesLate: number;
}

const EMPLOYEE_CLOCK_PATH = '/employee/clock';
const TIME_PUNCHES_PATH = '/time-punches';

interface PunchCopy {
  title: string;
  body: string;
  button: string;
  path: string;
}

/**
 * "4:00 PM". It builds the text from parts, because some ICU versions put a
 * narrow no-break space before "PM".
 */
function clockTime(iso: string, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(new Date(iso));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('hour')}:${get('minute')} ${get('dayPeriod')}`;
}

function copyFor(input: PunchReminderInput, tz: string): PunchCopy {
  const start = clockTime(input.startTime, tz);
  switch (input.kind) {
    case 'clock_in_employee':
      if (input.hasOldOpenPunch) {
        return {
          title: 'Your last shift is still open',
          body:
            `Clock out of it, then clock in for your ${start} shift. ` +
            'Ask your manager to correct the last clock-out time.',
          button: 'Open the time clock',
          path: EMPLOYEE_CLOCK_PATH,
        };
      }
      return {
        title: 'Did you clock in?',
        body: `Your shift started at ${start}. We have no clock-in for you. Clock in when you are at work.`,
        button: 'Clock in',
        path: EMPLOYEE_CLOCK_PATH,
      };
    case 'clock_in_manager':
      return {
        title: `${firstName(input.employeeName)} has not clocked in`,
        body: `The shift started at ${start}, ${plural(input.minutesLate, 'minute')} ago.`,
        button: 'See time punches',
        path: TIME_PUNCHES_PATH,
      };
    case 'clock_out_employee':
      return {
        title: 'You are still clocked in',
        body:
          `Your shift ended at ${clockTime(input.endTime, tz)}. Clock out when you finish. ` +
          'If you already left, clock out now and ask your manager to correct the time.',
        button: 'Clock out',
        path: EMPLOYEE_CLOCK_PATH,
      };
  }
}

/**
 * The push and the email for one reminder. generateEmailTemplate escapes
 * every text value, so names cannot inject HTML.
 */
export function buildPunchReminder(
  input: PunchReminderInput,
  appUrl: string,
): { push: ReminderPush; email: ReminderEmail } {
  const tz = safeTz(input.timezone);
  const { title, body, button, path } = copyFor(input, tz);
  const start = new Date(input.startTime);
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(start);
  const employee =
    input.kind === 'clock_in_manager'
      ? [{ label: 'Employee', value: input.employeeName?.trim() || 'A teammate' }]
      : [];

  return {
    push: { title, body, url: path, tag: `punch-${input.kind}-${input.shiftId}` },
    email: {
      subject: title,
      html: generateEmailTemplate({
        heading: title,
        message: body,
        detailsCard: {
          items: [
            { label: 'Restaurant', value: input.restaurantName?.trim() || 'Your restaurant' },
            ...employee,
            { label: 'Shift', value: `${day}, ${formatTimeRange(start, new Date(input.endTime), tz)}` },
          ],
        },
        ctaButton: { text: button, url: `${appUrl}${path}` },
      }),
    },
  };
}
