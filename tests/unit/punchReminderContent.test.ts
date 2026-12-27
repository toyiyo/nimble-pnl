import { describe, it, expect } from 'vitest';
import {
  buildPunchReminder,
  type PunchReminderInput,
} from '../../supabase/functions/_shared/punchReminderContent';

const APP_URL = 'https://app.example.test';

function input(over: Partial<PunchReminderInput> = {}): PunchReminderInput {
  return {
    kind: 'clock_in_employee',
    shiftId: 'shift-1',
    restaurantId: 'rest-1',
    employeeName: 'Maria Lopez',
    restaurantName: 'Blue Fig',
    // 15:00 to 22:00 in Chicago in December (CST, UTC-6).
    startTime: '2026-12-24T21:00:00Z',
    endTime: '2026-12-25T04:00:00Z',
    timezone: 'America/Chicago',
    hasOldOpenPunch: false,
    minutesLate: 15,
    ...over,
  };
}

describe('buildPunchReminder texts', () => {
  const cases = [
    {
      name: 'asks the employee about a missing clock-in',
      over: {},
      title: 'Did you clock in?',
      body: 'Your shift started at 3:00 PM. We have no clock-in for you. Clock in when you are at work.',
      path: '/employee/clock',
      button: 'Clock in',
    },
    {
      name: 'tells the employee to close an old open punch first',
      over: { hasOldOpenPunch: true },
      title: 'Your last shift is still open',
      body: 'Clock out of it, then clock in for your 3:00 PM shift. Ask your manager to correct the last clock-out time.',
      path: '/employee/clock',
      button: 'Open the time clock',
    },
    {
      name: 'tells the managers who did not clock in',
      over: { kind: 'clock_in_manager' as const },
      title: 'Maria has not clocked in',
      body: 'The shift started at 3:00 PM, 15 minutes ago.',
      path: '/time-punches',
      button: 'See time punches',
    },
    {
      name: 'tells the employee that the punch is still open after the shift',
      over: { kind: 'clock_out_employee' as const },
      title: 'You are still clocked in',
      body: 'Your shift ended at 10:00 PM. Clock out when you finish. If you already left, clock out now and ask your manager to correct the time.',
      path: '/employee/clock',
      button: 'Clock out',
    },
  ];

  it.each(cases)('$name', ({ over, title, body, path, button }) => {
    const { push, email } = buildPunchReminder(input(over), APP_URL);

    expect(push.title).toBe(title);
    expect(push.body).toBe(body);
    expect(push.url).toBe(`${path}?select_restaurant=rest-1`);
    expect(email.subject).toBe(title);
    expect(email.html).toContain(body);
    expect(email.html).toContain(`href="${APP_URL}${path}?select_restaurant=rest-1"`);
    expect(email.html).toContain(`<span style="color: #ffffff !important;">${button}</span>`);
  });

  it('keeps the old-punch flag out of the manager and clock-out texts', () => {
    for (const kind of ['clock_in_manager', 'clock_out_employee'] as const) {
      const flagged = buildPunchReminder(input({ kind, hasOldOpenPunch: true }), APP_URL);
      const plain = buildPunchReminder(input({ kind }), APP_URL);
      expect(flagged.push).toEqual(plain.push);
    }
  });

  it('writes "1 minute ago" for one minute', () => {
    const { push } = buildPunchReminder(input({ kind: 'clock_in_manager', minutesLate: 1 }), APP_URL);
    expect(push.body).toBe('The shift started at 3:00 PM, 1 minute ago.');
  });

  it('encodes the restaurant id in the link', () => {
    const { push, email } = buildPunchReminder(input({ restaurantId: 'a b&c' }), APP_URL);
    expect(push.url).toBe('/employee/clock?select_restaurant=a%20b%26c');
    expect(email.html).toContain(`href="${APP_URL}/employee/clock?select_restaurant=a%20b%26c"`);
  });

  it('uses a different push tag for each kind and shift', () => {
    const tags = [
      input({ kind: 'clock_in_employee' }),
      input({ kind: 'clock_in_manager' }),
      input({ kind: 'clock_out_employee' }),
      input({ kind: 'clock_in_employee', shiftId: 'shift-2' }),
    ].map((i) => buildPunchReminder(i, APP_URL).push.tag);
    expect(new Set(tags).size).toBe(tags.length);
  });
});

describe('buildPunchReminder with bad or missing data', () => {
  it('uses the default time zone for an invalid time zone and does not throw', () => {
    const { push } = buildPunchReminder(input({ timezone: 'Not/AZone' }), APP_URL);
    expect(push.body).toContain('3:00 PM');
  });

  it('uses the default time zone when the time zone is null', () => {
    const { push } = buildPunchReminder(input({ timezone: null }), APP_URL);
    expect(push.body).toContain('3:00 PM');
  });

  it('escapes the employee name and the restaurant name in the email HTML', () => {
    const { email } = buildPunchReminder(
      input({
        kind: 'clock_in_manager',
        employeeName: '<b>Ana</b>',
        restaurantName: '<img src=x>',
      }),
      APP_URL,
    );
    expect(email.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(email.html).not.toContain('<b>Ana</b>');
    expect(email.html).toContain('&lt;img src=x&gt;');
    expect(email.html).not.toContain('<img src=x>');
  });

  it('uses fallback words when the names are null', () => {
    const { push, email } = buildPunchReminder(
      input({ kind: 'clock_in_manager', employeeName: null, restaurantName: null }),
      APP_URL,
    );
    expect(push.title).toBe('A teammate has not clocked in');
    expect(email.html).toContain('Your restaurant');
  });
});
