import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({ role: 'owner' }));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant_id: 'rest-1', role: state.role } }),
}));
vi.mock('@/hooks/useCategorizationRulesV2', () => {
  const action = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  const rule = {
    id: 'rule-1', rule_name: 'Produce', applies_to: 'bank_transactions', is_split_rule: false, priority: 0, is_active: true,
    auto_apply: false, apply_count: 0, vendor_key: 'sample produce', category: { account_name: 'Food', account_code: '5100', is_active: true },
  };
  return {
    useCategorizationRulesV2: () => ({ data: [rule], isLoading: false }),
    useCreateRuleV2: action, useUpdateRuleV2: action, useDeleteRuleV2: action, useApplyRulesV2: action,
  };
});
vi.mock('@/components/banking/AutoTransferSetting', () => ({ AutoTransferSetting: () => null }));
vi.mock('@/hooks/useSuppliers', () => ({ useSuppliers: () => ({ suppliers: [], createSupplier: vi.fn() }) }));
vi.mock('@/hooks/useChartOfAccounts', () => ({ useChartOfAccounts: () => ({ accounts: [] }) }));
vi.mock('@/hooks/useConnectedBanks', () => ({ useConnectedBanks: () => ({ data: [], isSuccess: true }) }));
vi.mock('@/hooks/useAISuggestRules', () => ({ useAISuggestRules: () => ({ mutate: vi.fn(), isPending: false }) }));

import { EnhancedCategoryRulesDialog } from '@/components/banking/EnhancedCategoryRulesDialog';

const open = (props = {}) => render(<EnhancedCategoryRulesDialog open onOpenChange={vi.fn()} {...props} />);
const EDIT_BUTTONS = [/add new rule/i, /ai suggest/i, /apply to existing/i, /edit rule/i, /delete rule/i];

describe('EnhancedCategoryRulesDialog, who can change a rule', () => {
  beforeEach(() => { state.role = 'owner'; });

  it.each(['owner', 'manager'])('lets a %s change rules', (role) => {
    state.role = role;
    open();
    for (const name of EDIT_BUTTONS) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.queryByText(/only an owner or a manager/i)).toBeNull();
  });

  it.each(['collaborator_accountant', 'chef'])('shows the rules to a %s with no way to change them', (role) => {
    state.role = role;
    open();
    expect(screen.getByText('Produce')).toBeInTheDocument();
    expect(screen.getByText(/only an owner or a manager can change rules/i)).toBeInTheDocument();
    for (const name of EDIT_BUTTONS) expect(screen.queryByRole('button', { name })).toBeNull();
    for (const control of screen.getAllByRole('switch')) expect(control).toBeDisabled();
  });

  it('says what the switch does', () => {
    open();
    expect(screen.getByText(/auto on: the rule runs on new records in the background\. auto off: it runs only when you select "apply to existing"\./i)).toBeInTheDocument();
  });

  it('does not open the form from a bank line for an accountant', () => {
    state.role = 'collaborator_accountant';
    open({ prefilledRule: { ruleName: 'New', appliesTo: 'bank_transactions' } });
    expect(document.getElementById('rule-form')).toBeNull();
  });
});

describe('EnhancedCategoryRulesDialog, the scroll to the form', () => {
  beforeEach(() => {
    state.role = 'owner';
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const openForm = {
    'a prefilled rule': () => open({ prefilledRule: { ruleName: 'New', appliesTo: 'bank_transactions' } }),
    'Edit rule': () => {
      const view = open();
      fireEvent.click(screen.getByRole('button', { name: /edit rule/i }));
      return view;
    },
  };

  it.each(Object.entries(openForm))('does not run after the dialog goes away: %s', (_, show) => {
    const { unmount } = show();
    unmount();
    const find = vi.spyOn(document, 'getElementById');
    vi.advanceTimersByTime(1000);
    expect(find).not.toHaveBeenCalledWith('rule-form');
  });

  it.each(Object.entries(openForm))('runs while the dialog is open: %s', (_, show) => {
    show();
    const scroll = vi.fn();
    document.getElementById('rule-form')!.scrollIntoView = scroll;
    vi.advanceTimersByTime(1000);
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});
