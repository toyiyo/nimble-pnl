import { describe, it, expect } from 'vitest';
import { NOTIFICATION_TYPES, type NotificationType, type NotificationChannel } from '../../src/lib/notificationTypes';
import type { NotificationType as ResolverNotificationType } from '../../supabase/functions/_shared/resolveChannels';

// The resolver's NotificationType union isn't introspectable at runtime, so we
// hand-maintain a mirror list here purely for the drift check below. If this
// list and src/lib/notificationTypes.ts diverge, either this test or the
// exhaustiveness check further down will fail — forcing both files (and the
// migration's CHECK constraint, reviewed by hand) to be updated together.
const RESOLVER_TYPES: ResolverNotificationType[] = [
  'schedule_published',
  'shift_created',
  'shift_modified',
  'shift_deleted',
  'open_shifts_broadcast',
  'shift_trade_created',
  'shift_trade_accepted',
  'shift_trade_approved',
  'shift_trade_rejected',
  'shift_trade_cancelled',
  'time_off_requested',
  'time_off_approved',
  'time_off_rejected',
  'pin_reset',
  'availability_reminder',
  'open_shift_claim_reviewed',
  'bank_reauth_required',
  'shift_trade_reminder',
  'shift_trade_unclaimed',
  'late_clock_in',
  'missed_clock_out',
];

// Compile-time guard: every catalog key must be assignable to the resolver's
// union (and vice versa via the mirror list above). If someone adds a key to
// one file and not the other, this line stops compiling.
function assertNotificationTypeAssignable(_key: NotificationType): ResolverNotificationType {
  return _key;
}
void assertNotificationTypeAssignable;

describe('NOTIFICATION_TYPES catalog', () => {
  it('has exactly 21 rows', () => {
    expect(NOTIFICATION_TYPES).toHaveLength(21);
  });

  it('has no duplicate keys', () => {
    const keys = NOTIFICATION_TYPES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keys exactly match the resolver NotificationType union (drift guard)', () => {
    const catalogKeys = new Set(NOTIFICATION_TYPES.map((t) => t.key));
    const resolverKeys = new Set(RESOLVER_TYPES);
    expect(catalogKeys).toEqual(resolverKeys);
  });

  it('every row has a non-empty label and a known group', () => {
    const validGroups = new Set(['Scheduling', 'Trades', 'Time off', 'Access', 'Banking', 'Time clock']);
    for (const t of NOTIFICATION_TYPES) {
      expect(t.label.length).toBeGreaterThan(0);
      expect(validGroups.has(t.group)).toBe(true);
    }
  });

  it('every row lists at least one channel, and only known channels', () => {
    const validChannels: NotificationChannel[] = ['email', 'push'];
    for (const t of NOTIFICATION_TYPES) {
      expect(t.channels.length).toBeGreaterThan(0);
      for (const ch of t.channels) {
        expect(validChannels).toContain(ch);
      }
      expect(new Set(t.channels).size).toBe(t.channels.length);
    }
  });

  it('email-only types (no push) are exactly time_off_requested, availability_reminder', () => {
    const emailOnly = NOTIFICATION_TYPES.filter((t) => !t.channels.includes('push')).map((t) => t.key).sort();
    expect(emailOnly).toEqual(['availability_reminder', 'time_off_requested'].sort());
  });

  it('push-only types (no email) are exactly shift_trade_reminder', () => {
    const pushOnly = NOTIFICATION_TYPES.filter((t) => !t.channels.includes('email')).map((t) => t.key);
    expect(pushOnly).toEqual(['shift_trade_reminder']);
  });

  it('shift_trade_reminder is a push-only Trades row', () => {
    const row = NOTIFICATION_TYPES.find((t) => t.key === 'shift_trade_reminder');
    expect(row).toEqual({
      key: 'shift_trade_reminder',
      label: 'Open trade reminder',
      group: 'Trades',
      channels: ['push'],
    });
  });

  it('shift_trade_unclaimed is an email and push Trades row', () => {
    const row = NOTIFICATION_TYPES.find((t) => t.key === 'shift_trade_unclaimed');
    expect(row).toEqual({
      key: 'shift_trade_unclaimed',
      label: 'Open trade not taken',
      group: 'Trades',
      channels: ['email', 'push'],
    });
  });

  it('the Time clock group holds the two punch reminder types', () => {
    expect(NOTIFICATION_TYPES.filter((t) => t.group === 'Time clock')).toEqual([
      { key: 'late_clock_in', label: 'Late clock-in', group: 'Time clock', channels: ['email', 'push'] },
      { key: 'missed_clock_out', label: 'Missed clock-out', group: 'Time clock', channels: ['email', 'push'] },
    ]);
  });

  it('does NOT include weekly_brief (the feature is deleted)', () => {
    const keys = NOTIFICATION_TYPES.map((t) => t.key);
    expect(keys).not.toContain('weekly_brief');
  });
});
