import { describe, it, expect } from 'vitest';

import {
  resolveCommissionsView,
  parseCommissionsTab,
  type CommissionsViewInput,
} from '@/lib/commissions/commissionsPageState';

// The happy path: an editor, data loaded, Focus with the item feed, rules exist.
const base: CommissionsViewInput = {
  permissionsResolved: true,
  canView: true,
  canEdit: true,
  isLoading: false,
  error: null,
  focusConnected: true,
  toastConnected: false,
  focusItemFeed: true,
  hasRules: true,
};

describe('resolveCommissionsView (D9 rights and states)', () => {
  it('does not show no-pos when only Toast is connected', () => {
    const view = resolveCommissionsView({
      ...base,
      focusConnected: false,
      focusItemFeed: false,
      toastConnected: true,
    });
    expect(view).toBe('tabs');
  });

  it('shows no-pos when neither Focus nor Toast is connected', () => {
    expect(
      resolveCommissionsView({ ...base, focusConnected: false, toastConnected: false }),
    ).toBe('no-pos');
  });

  it('shows the skeleton while the permissions are not resolved', () => {
    expect(resolveCommissionsView({ ...base, permissionsResolved: false })).toBe('loading');
  });

  it('shows the skeleton while permissions are not resolved, even without view rights', () => {
    expect(
      resolveCommissionsView({ ...base, permissionsResolved: false, canView: false }),
    ).toBe('loading');
  });

  it('shows no access without view:payroll', () => {
    expect(resolveCommissionsView({ ...base, canView: false, canEdit: false })).toBe('no-access');
  });

  it('shows no access without view:payroll, also when the data is not loaded', () => {
    expect(
      resolveCommissionsView({ ...base, canView: false, canEdit: false, isLoading: true }),
    ).toBe('no-access');
  });

  it('shows the skeleton while the data loads', () => {
    expect(resolveCommissionsView({ ...base, isLoading: true })).toBe('loading');
  });

  it('shows the error state on a read error', () => {
    expect(resolveCommissionsView({ ...base, error: new Error('boom') })).toBe('error');
  });

  it('shows the error state before the Focus checks', () => {
    expect(
      resolveCommissionsView({ ...base, error: new Error('boom'), focusConnected: false }),
    ).toBe('error');
  });

  it('shows the no-POS state when Focus is not connected', () => {
    expect(
      resolveCommissionsView({ ...base, focusConnected: false, focusItemFeed: false }),
    ).toBe('no-pos');
  });

  it('shows the no-item-feed state when Focus sends daily totals only', () => {
    expect(resolveCommissionsView({ ...base, focusItemFeed: false })).toBe('no-item-feed');
  });

  it('checks the POS before the rules', () => {
    expect(
      resolveCommissionsView({ ...base, focusItemFeed: false, hasRules: false, canEdit: false }),
    ).toBe('no-item-feed');
  });

  it('shows "not set up" with no rules and no edit:payroll', () => {
    expect(resolveCommissionsView({ ...base, hasRules: false, canEdit: false })).toBe(
      'not-set-up',
    );
  });

  it('shows the 3-step setup with no rules and edit:payroll', () => {
    expect(resolveCommissionsView({ ...base, hasRules: false })).toBe('setup');
  });

  it('shows the tabs when rules exist and the user can edit', () => {
    expect(resolveCommissionsView(base)).toBe('tabs');
  });

  it('shows the read-only tabs when rules exist and the user cannot edit', () => {
    expect(resolveCommissionsView({ ...base, canEdit: false })).toBe('tabs-read-only');
  });
});

describe('parseCommissionsTab', () => {
  it('gives payouts when the param is missing', () => {
    expect(parseCommissionsTab(null)).toBe('payouts');
  });

  it('gives payouts for an unknown value', () => {
    expect(parseCommissionsTab('settings')).toBe('payouts');
  });

  it.each(['payouts', 'items', 'people'] as const)('keeps the valid tab %s', (tab) => {
    expect(parseCommissionsTab(tab)).toBe(tab);
  });
});
