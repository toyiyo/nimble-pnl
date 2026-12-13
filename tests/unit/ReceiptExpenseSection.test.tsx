import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  ReceiptExpenseSection,
  type ReceiptExpenseSectionProps,
} from '@/components/receipt/ReceiptExpenseSection';

vi.mock('@/components/banking/SearchableAccountSelector', () => ({
  SearchableAccountSelector: ({
    triggerId,
    value,
    onValueChange,
    disabled,
  }: {
    triggerId?: string;
    value?: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      id={triggerId}
      data-value={value ?? ''}
      disabled={disabled}
      onClick={() => onValueChange('acct-9')}
    >
      category picker
    </button>
  ),
}));

function renderSection(overrides: Partial<ReceiptExpenseSectionProps> = {}) {
  const props: ReceiptExpenseSectionProps = {
    mode: 'before-import',
    open: false,
    onOpenChange: vi.fn(),
    draft: { amount: '412.80', categoryId: 'acct-1', paymentMethod: 'other', referenceNumber: '' },
    onDraftChange: vi.fn(),
    errors: {},
    formError: null,
    vendorName: 'Sysco',
    purchaseDate: '2026-12-09',
    linkedAmount: null,
    showCogsWarning: false,
    isBusy: false,
    onSave: vi.fn(),
    ...overrides,
  };
  const utils = render(
    <MemoryRouter>
      <ReceiptExpenseSection {...props} />
    </MemoryRouter>,
  );
  return { ...utils, props };
}

describe('ReceiptExpenseSection', () => {
  it('renders nothing in hidden mode', () => {
    const { container } = renderSection({ mode: 'hidden' });
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the linked line and a link to Expenses in linked mode', () => {
    renderSection({ mode: 'linked', linkedAmount: 412.8 });
    expect(screen.getByText(/Added to expenses · \$412\.80/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View in Expenses' })).toHaveAttribute(
      'href',
      '/expenses',
    );
    expect(screen.queryByLabelText('Amount')).not.toBeInTheDocument();
  });

  it('disables the checkbox while the import runs', () => {
    renderSection({ mode: 'before-import', open: true, isBusy: true });
    expect(screen.getByRole('checkbox', { name: 'Also add as expense' })).toBeDisabled();
  });

  it('binds the checkbox to its label and hides fields while off', () => {
    const { props } = renderSection({ mode: 'before-import', open: false });
    const checkbox = screen.getByRole('checkbox', { name: 'Also add as expense' });
    expect(checkbox).toHaveAttribute('id', 'receipt-add-expense');
    expect(checkbox).not.toBeChecked();
    expect(screen.queryByLabelText('Amount')).not.toBeInTheDocument();
    fireEvent.click(checkbox);
    expect(props.onOpenChange).toHaveBeenCalledWith(true);
  });

  it('shows the fields with bound labels when the checkbox is on', () => {
    renderSection({ mode: 'before-import', open: true });
    expect(screen.getByRole('checkbox', { name: 'Also add as expense' })).toBeChecked();
    expect(screen.getByText(/Vendor: Sysco · Date: Dec 9, 2026 \(change above\)/)).toBeInTheDocument();
    const amount = screen.getByLabelText('Amount');
    expect(amount).toHaveAttribute('type', 'text');
    expect(amount).toHaveAttribute('inputmode', 'decimal');
    expect(amount).toHaveValue('412.80');
    expect(screen.getByLabelText('Category')).toHaveAttribute('id', 'receipt-expense-category');
    expect(screen.getByLabelText('Payment method')).toBeInTheDocument();
    expect(
      screen.getByText('Card purchase? Match it when the bank charge arrives.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Invoice #')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Save expense' })).not.toBeInTheDocument();
  });

  it('sends draft changes through onDraftChange', () => {
    const { props } = renderSection({ open: true });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
    expect(props.onDraftChange).toHaveBeenCalledWith({ amount: '10' });
    fireEvent.change(screen.getByLabelText('Invoice #'), { target: { value: 'INV-1' } });
    expect(props.onDraftChange).toHaveBeenCalledWith({ referenceNumber: 'INV-1' });
    fireEvent.click(screen.getByLabelText('Category'));
    expect(props.onDraftChange).toHaveBeenCalledWith({ categoryId: 'acct-9' });
  });

  it('shows the no food cost hint when there is no cogs account', () => {
    renderSection({ open: true, showCogsWarning: true });
    expect(
      screen.getByText('No food cost account. Pick a category or leave blank.'),
    ).toBeInTheDocument();
  });

  it('wires field errors with aria-invalid and aria-describedby', () => {
    renderSection({
      open: true,
      errors: {
        amount: 'Enter an amount greater than zero.',
        vendor: 'Enter a vendor name.',
        date: 'Enter a purchase date.',
      },
    });
    const amount = screen.getByLabelText('Amount');
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    const describedBy = amount.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)).toHaveTextContent(
      'Enter an amount greater than zero.',
    );
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent);
    expect(alerts).toEqual(
      expect.arrayContaining(['Enter a vendor name.', 'Enter a purchase date.']),
    );
  });

  it('leaves aria-invalid off when the amount has no error', () => {
    renderSection({ open: true });
    const amount = screen.getByLabelText('Amount');
    expect(amount).not.toHaveAttribute('aria-invalid', 'true');
    expect(amount).not.toHaveAttribute('aria-describedby');
  });

  it('shows the Add as expense button in after-import mode and opens the fields', () => {
    const { props } = renderSection({ mode: 'after-import', open: false });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add as expense' }));
    expect(props.onOpenChange).toHaveBeenCalledWith(true);
  });

  it('shows Save expense and a form error in after-import mode when open', () => {
    const { props } = renderSection({
      mode: 'after-import',
      open: true,
      formError: 'Could not save the expense.',
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save the expense.');
    fireEvent.click(screen.getByRole('button', { name: 'Save expense' }));
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it('disables Save expense with progress text while pending', () => {
    renderSection({ mode: 'after-import', open: true, isBusy: true });
    const save = screen.getByRole('button', { name: /Saving/ });
    expect(save).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save expense' })).not.toBeInTheDocument();
  });

  it('disables Add as expense with progress text while pending', () => {
    renderSection({ mode: 'after-import', open: false, isBusy: true });
    expect(screen.getByRole('button', { name: /Saving/ })).toBeDisabled();
  });
});
