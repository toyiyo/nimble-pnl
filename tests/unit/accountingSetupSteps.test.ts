import { describe, expect, it } from 'vitest';

import {
  attentionItems, guideProgress, guideSteps, hasStartedBooks,
  type AccountingAttention, type AccountingSetup, type GuideAccess,
} from '@/lib/accounting/setupSteps';
import { ROLE_CAPABILITIES } from '@/lib/permissions/definitions';
import type { Role } from '@/lib/permissions/types';

const NEW_STORE: AccountingSetup = {
  has_accounts: false, has_bank: false, has_rule: false, has_opening: false, has_sales: true, has_sales_posting: false,
  has_payroll: false, has_loan: false, has_equipment: false, has_brands: false, has_reconciliation: false, has_closed_month: false,
};
const NOTHING_OPEN: AccountingAttention = {
  lines_to_review: 0, loan_payments: 0, sales_days: 0, monthly_entries: 0, statement_banks: 0, open_month: null, open_months: 0,
};

const accessOf = (role: Role, more: Partial<GuideAccess> = {}): GuideAccess => ({
  role,
  hasCapability: (capability) => ROLE_CAPABILITIES[role].includes(capability),
  hasFeature: () => true,
  canOpen: () => true,
  ...more,
});

const STEP_FACTS: [string, keyof AccountingSetup][] = [
  ['accounts', 'has_accounts'],
  ['bank', 'has_bank'],
  ['rules', 'has_rule'],
  ['opening', 'has_opening'],
  ['sales-posting', 'has_sales_posting'],
  ['payroll', 'has_payroll'],
  ['loan', 'has_loan'],
  ['equipment', 'has_equipment'],
  ['brands', 'has_brands'],
  ['reconcile', 'has_reconciliation'],
  ['month-close', 'has_closed_month'],
];

describe('guideSteps', () => {
  it('shows the steps in the order of the setup', () => {
    expect(guideSteps(NEW_STORE, accessOf('owner')).map((step) => step.id)).toEqual(STEP_FACTS.map(([id]) => id));
  });

  it.each(STEP_FACTS)('step %s: open without the data, done with it', (id, fact) => {
    const stateOf = (setup: AccountingSetup) => guideSteps(setup, accessOf('owner')).find((step) => step.id === id)?.state;
    expect(stateOf(NEW_STORE)).toBe('open');
    expect(stateOf({ ...NEW_STORE, [fact]: true })).toBe('done');
  });

  it('marks the steps that many stores do not need', () => {
    const optional = guideSteps(NEW_STORE, accessOf('owner')).filter((step) => step.skipText !== null);
    expect(optional.map((step) => step.id)).toEqual(['payroll', 'loan', 'equipment', 'brands']);
  });

  it('makes sales posting optional for a store with no register sale', () => {
    const step = guideSteps({ ...NEW_STORE, has_sales: false }, accessOf('owner')).find(({ id }) => id === 'sales-posting');
    expect(step?.skipText).toBe('Skip it when no register is connected.');
  });

  it('hides a step whose state or page the role cannot read', () => {
    const access = accessOf('owner', { canOpen: (path) => path !== '/loans' });
    const ids = guideSteps({ ...NEW_STORE, has_payroll: null, has_equipment: null }, access).map((step) => step.id);
    expect(ids).not.toContain('payroll');
    expect(ids).not.toContain('equipment');
    expect(ids).not.toContain('loan');
  });

  it('tells a manager which steps a different person does', () => {
    const steps = guideSteps(NEW_STORE, accessOf('manager'));
    const others = steps.filter((step) => step.state === 'other_role');
    expect(others.map((step) => step.id)).toEqual(['accounts', 'sales-posting', 'brands', 'month-close']);
    expect(others.every((step) => step.whoDoes)).toBe(true);
  });

  it('tells the accountant that the owner or a manager makes the rules', () => {
    const rules = guideSteps(NEW_STORE, accessOf('collaborator_accountant')).find((step) => step.id === 'rules');
    expect(rules?.state).toBe('other_role');
  });

  it('locks the steps that the plan does not have, but not a step that is done', () => {
    const access = accessOf('owner', { hasFeature: () => false });
    const steps = guideSteps({ ...NEW_STORE, has_bank: true }, access);
    expect(steps.filter((step) => step.state === 'locked').map((step) => step.id))
      .toEqual(['rules', 'payroll', 'loan', 'equipment', 'reconcile', 'month-close']);
    expect(steps.find((step) => step.id === 'bank')?.state).toBe('done');
  });
});

describe('guideProgress', () => {
  it('counts only the steps that the store needs', () => {
    expect(guideProgress(guideSteps({ ...NEW_STORE, has_accounts: true, has_loan: true }, accessOf('owner'))))
      .toEqual({ done: 1, total: 7, isComplete: false });
  });

  it('is complete without the optional steps', () => {
    const setup = {
      ...NEW_STORE, has_accounts: true, has_bank: true, has_rule: true, has_opening: true,
      has_sales_posting: true, has_reconciliation: true, has_closed_month: true,
    };
    expect(guideProgress(guideSteps(setup, accessOf('owner')))).toEqual({ done: 7, total: 7, isComplete: true });
  });

  it('is complete for a manager when only the steps of the owner are open', () => {
    const setup = { ...NEW_STORE, has_accounts: true, has_bank: true, has_rule: true, has_opening: true, has_reconciliation: true };
    expect(guideProgress(guideSteps(setup, accessOf('manager')))).toEqual({ done: 5, total: 7, isComplete: true });
  });

  it('does not count a locked step, so a smaller plan can finish', () => {
    const setup = { ...NEW_STORE, has_accounts: true, has_opening: true, has_sales_posting: true };
    const progress = guideProgress(guideSteps(setup, accessOf('owner', { hasFeature: () => false })));
    expect(progress).toEqual({ done: 3, total: 3, isComplete: true });
  });
});

describe('hasStartedBooks', () => {
  it('needs the accounts and one more step after the bank', () => {
    expect(hasStartedBooks({ ...NEW_STORE, has_accounts: true, has_bank: true })).toBe(false);
    expect(hasStartedBooks({ ...NEW_STORE, has_loan: true })).toBe(false);
    expect(hasStartedBooks({ ...NEW_STORE, has_accounts: true, has_rule: true })).toBe(true);
  });
});

describe('attentionItems', () => {
  const all = accessOf('owner');

  it('gives no item when nothing waits', () => {
    expect(attentionItems(NOTHING_OPEN, all)).toEqual([]);
    expect(attentionItems({ ...NOTHING_OPEN, monthly_entries: null }, all)).toEqual([]);
  });

  it.each([
    [{ lines_to_review: 1 }, '1 bank line needs a category', '/transactions?show=uncategorized'],
    [{ lines_to_review: 100 }, '100 or more bank lines need a category', '/transactions?show=uncategorized'],
    [{ loan_payments: 2 }, '2 loan payments need a split', '/loans'],
    [{ sales_days: 1 }, '1 day of sales waits for you', '/banking/sales-posting'],
    [{ monthly_entries: 3 }, '3 months need their part of the equipment cost', '/assets?tab=monthly'],
    [{ statement_banks: 1 }, '1 bank account has no check for last month', '/banking/reconcile'],
    [{ open_month: '2026-05-01', open_months: 1 }, 'May 2026 is finished, but not closed', '/banking/month-close'],
    [{ open_month: '2026-03-01', open_months: 3 }, '3 finished months are open, from March 2026', '/banking/month-close'],
  ])('%j', (open, text, path) => {
    const items = attentionItems({ ...NOTHING_OPEN, ...open }, all);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text, path });
  });

  it('gives a manager no month to close, and a reader no work at all', () => {
    const work = { ...NOTHING_OPEN, lines_to_review: 1, open_month: '2026-05-01', open_months: 1 };
    expect(attentionItems(work, accessOf('manager')).map(({ id }) => id)).toEqual(['lines']);
    expect(attentionItems(work, accessOf('collaborator_tax_preparer'))).toEqual([]);
  });

  it('hides the work of a page that the role or the plan cannot open', () => {
    const work = { ...NOTHING_OPEN, loan_payments: 1, statement_banks: 1, lines_to_review: 1 };
    expect(attentionItems(work, { ...all, canOpen: (path) => path !== '/banking/reconcile' }).map(({ id }) => id))
      .toEqual(['lines', 'loan-payments']);
    expect(attentionItems(work, { ...all, hasFeature: () => false }).map(({ id }) => id)).toEqual(['lines']);
  });
});
