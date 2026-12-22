import { describe, it, expect } from 'vitest';
import {
  pickDefaultExpenseCategoryId,
  hasActiveCogsAccount,
  initialReceiptExpenseDraft,
  validateReceiptExpense,
  hasActiveExpense,
  expenseErrorMessage,
  parseExpenseAmount,
  receiptExpenseAmount,
  type ExpenseCategoryAccount,
  type ReceiptExpenseDraft,
} from '@/lib/receiptExpense';

const account = (overrides: Partial<ExpenseCategoryAccount>): ExpenseCategoryAccount => ({
  id: 'acc',
  account_code: '5000',
  account_type: 'cogs',
  account_subtype: null,
  is_active: true,
  ...overrides,
});

const draft = (overrides: Partial<ReceiptExpenseDraft> = {}): ReceiptExpenseDraft => ({
  amount: '412.80',
  categoryId: 'cat-1',
  paymentMethod: 'other',
  referenceNumber: '',
  ...overrides,
});

describe('hasActiveCogsAccount', () => {
  it('returns true when one active cogs account exists', () => {
    expect(hasActiveCogsAccount([account({ account_type: 'expense' }), account({})])).toBe(true);
  });

  it('returns false for inactive or non-cogs accounts', () => {
    expect(
      hasActiveCogsAccount([account({ is_active: false }), account({ account_type: 'expense' })]),
    ).toBe(false);
  });

  it('returns false for null or empty input', () => {
    expect(hasActiveCogsAccount(null)).toBe(false);
    expect(hasActiveCogsAccount([])).toBe(false);
  });
});

describe('pickDefaultExpenseCategoryId', () => {
  it('picks the active cogs account with code 5100', () => {
    const accounts = [
      account({ id: 'food', account_code: '5200', account_subtype: 'food_cost' }),
      account({ id: 'main', account_code: '5100', account_subtype: 'food_cost' }),
    ];
    expect(pickDefaultExpenseCategoryId(accounts)).toBe('main');
  });

  it('falls back to the first active cogs food_cost account', () => {
    const accounts = [
      account({ id: 'bev', account_code: '5300', account_subtype: 'beverage_cost' }),
      account({ id: 'food-a', account_code: '5210', account_subtype: 'food_cost' }),
      account({ id: 'food-b', account_code: '5220', account_subtype: 'food_cost' }),
    ];
    expect(pickDefaultExpenseCategoryId(accounts)).toBe('food-a');
  });

  it('returns null when no account matches', () => {
    const accounts = [
      account({ id: 'exp', account_type: 'expense', account_code: '5100' }),
      account({ id: 'bev', account_subtype: 'beverage_cost' }),
    ];
    expect(pickDefaultExpenseCategoryId(accounts)).toBeNull();
    expect(pickDefaultExpenseCategoryId([])).toBeNull();
    expect(pickDefaultExpenseCategoryId(undefined)).toBeNull();
  });

  it('skips inactive accounts', () => {
    const accounts = [
      account({ id: 'old', account_code: '5100', is_active: false }),
      account({ id: 'old-food', account_subtype: 'food_cost', is_active: false }),
      account({ id: 'food', account_code: '5250', account_subtype: 'food_cost' }),
    ];
    expect(pickDefaultExpenseCategoryId(accounts)).toBe('food');
  });
});

describe('initialReceiptExpenseDraft', () => {
  it('builds the draft from the receipt total', () => {
    expect(initialReceiptExpenseDraft({ total_amount: 412.8 }, 'cat-1')).toEqual({
      amount: '412.8',
      categoryId: 'cat-1',
      paymentMethod: 'other',
      referenceNumber: '',
    });
  });

  it('uses an empty amount when the total is null', () => {
    expect(initialReceiptExpenseDraft({ total_amount: null }, null)).toEqual({
      amount: '',
      categoryId: null,
      paymentMethod: 'other',
      referenceNumber: '',
    });
  });
});

describe('parseExpenseAmount', () => {
  it('parses a decimal string', () => {
    expect(parseExpenseAmount('412.80')).toBe(412.8);
    expect(parseExpenseAmount(' 12 ')).toBe(12);
  });

  it('returns null for blank or non-numeric text', () => {
    expect(parseExpenseAmount('')).toBeNull();
    expect(parseExpenseAmount('   ')).toBeNull();
    expect(parseExpenseAmount('abc')).toBeNull();
    expect(parseExpenseAmount('12abc')).toBeNull();
    expect(parseExpenseAmount('Infinity')).toBeNull();
  });

  it('ignores a dollar sign and thousands separators', () => {
    expect(parseExpenseAmount('$42.50')).toBe(42.5);
    expect(parseExpenseAmount('1,234.56')).toBe(1234.56);
  });

  it('rejects hex, exponent, and signed forms', () => {
    expect(parseExpenseAmount('0x10')).toBeNull();
    expect(parseExpenseAmount('1e3')).toBeNull();
    expect(parseExpenseAmount('-5')).toBeNull();
    expect(parseExpenseAmount('+5')).toBeNull();
  });

  it('rejects a comma that is not a thousands separator', () => {
    expect(parseExpenseAmount('1,5')).toBeNull();
    expect(parseExpenseAmount('1.234,56')).toBeNull();
    expect(parseExpenseAmount('1,2,3')).toBeNull();
    expect(parseExpenseAmount('12,34.56')).toBeNull();
    expect(parseExpenseAmount('1,234,567.89')).toBe(1234567.89);
  });

  it('rounds to cents', () => {
    expect(parseExpenseAmount('12.344')).toBe(12.34);
    expect(parseExpenseAmount('12.346')).toBe(12.35);
  });

  it('rounds a half cent up, the same as NUMERIC round()', () => {
    expect(parseExpenseAmount('1.005')).toBe(1.01);
    expect(parseExpenseAmount('4.015')).toBe(4.02);
    expect(parseExpenseAmount('1.125')).toBe(1.13);
    expect(parseExpenseAmount('0.995')).toBe(1);
    expect(parseExpenseAmount('.005')).toBe(0.01);
    expect(parseExpenseAmount('0.004')).toBe(0);
    expect(parseExpenseAmount('7.')).toBe(7);
  });
});

describe('receiptExpenseAmount', () => {
  it('returns the total as text, or blank when the total is missing', () => {
    expect(receiptExpenseAmount({ total_amount: 42.5 })).toBe('42.5');
    expect(receiptExpenseAmount({ total_amount: null })).toBe('');
  });
});

describe('validateReceiptExpense', () => {
  it('returns no errors for a valid draft', () => {
    expect(validateReceiptExpense(draft(), 'Sysco', '2026-12-01')).toEqual({});
  });

  it('flags a blank vendor', () => {
    expect(validateReceiptExpense(draft(), '   ', '2026-12-01')).toHaveProperty('vendor');
    expect(validateReceiptExpense(draft(), null, '2026-12-01')).toHaveProperty('vendor');
  });

  it('flags a null date', () => {
    expect(validateReceiptExpense(draft(), 'Sysco', null)).toHaveProperty('date');
  });

  it('flags a zero amount', () => {
    expect(validateReceiptExpense(draft({ amount: '0' }), 'Sysco', '2026-12-01')).toHaveProperty('amount');
  });

  it('flags an amount that rounds to zero', () => {
    expect(validateReceiptExpense(draft({ amount: '0.001' }), 'Sysco', '2026-12-01')).toHaveProperty('amount');
  });

  it('flags a text amount', () => {
    expect(validateReceiptExpense(draft({ amount: 'abc' }), 'Sysco', '2026-12-01')).toHaveProperty('amount');
  });

  it('flags an amount above the NUMERIC(15,2) limit', () => {
    expect(validateReceiptExpense(draft({ amount: '10000000000000' }), 'Sysco', '2026-12-01')).toHaveProperty(
      'amount',
      'Enter a smaller amount.',
    );
  });

  it('flags an amount that rounds above the NUMERIC(15,2) limit', () => {
    expect(validateReceiptExpense(draft({ amount: '9999999999999.996' }), 'Sysco', '2026-12-01')).toHaveProperty(
      'amount',
      'Enter a smaller amount.',
    );
  });

  it('flags a negative amount', () => {
    expect(validateReceiptExpense(draft({ amount: '-5' }), 'Sysco', '2026-12-01')).toHaveProperty('amount');
  });
});

describe('hasActiveExpense', () => {
  it('is false when there is no linked expense', () => {
    expect(hasActiveExpense({ pending_outflow: null })).toBe(false);
    expect(hasActiveExpense({})).toBe(false);
  });

  it('is true when the linked expense is open', () => {
    expect(hasActiveExpense({ pending_outflow: { id: 'po', amount: 10, status: 'pending' } })).toBe(true);
  });

  it('is false when the linked expense is voided', () => {
    expect(hasActiveExpense({ pending_outflow: { id: 'po', amount: 10, status: 'voided' } })).toBe(false);
  });
});

describe('expenseErrorMessage', () => {
  it('maps a unique violation', () => {
    expect(expenseErrorMessage({ code: '23505', message: 'dup' })).toBe('This receipt already has an expense.');
  });

  it('maps a permission error', () => {
    expect(expenseErrorMessage({ code: '42501', message: 'denied' })).toBe(
      'You do not have permission to add expenses.',
    );
  });

  it('maps a numeric overflow', () => {
    expect(expenseErrorMessage({ code: '22003', message: 'overflow' })).toBe('The amount is too large.');
  });

  it('returns a generic text for other errors', () => {
    const generic = expenseErrorMessage(new Error('boom'));
    expect(generic).toBe(expenseErrorMessage(null));
    expect(generic).toMatch(/could not add the expense/i);
  });
});
