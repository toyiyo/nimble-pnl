import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { EditExpenseSheet } from '@/components/pending-outflows/EditExpenseSheet';
import type { PendingOutflow } from '@/types/pending-outflows';

const toastSpy = vi.fn();
const updateMutateAsyncMock = vi.fn();
const deleteMutateAsyncMock = vi.fn();

// `2026-12-11T03:00:00Z` is 2026-12-10 in America/Los_Angeles.
const INSTANT = '2026-12-11T03:00:00Z';

const mockRestaurantContext = vi.hoisted(() => ({
  selectedRestaurant: null as { restaurant: { timezone?: string | null } } | null,
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => mockRestaurantContext,
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastSpy }),
}));

// A stable array. The sheet effect depends on `suppliers`, so a new array on each render loops.
const mockSuppliers = vi.hoisted(() => ({
  suppliers: [{ id: 'sup-1', name: 'Vendor One' }],
  createSupplier: () => Promise.resolve({ id: 'sup-2', name: 'New' }),
}));

vi.mock('@/hooks/useSuppliers', () => ({
  useSuppliers: () => mockSuppliers,
}));

vi.mock('@/hooks/usePendingOutflows', () => ({
  usePendingOutflowMutations: () => ({
    updatePendingOutflow: { mutateAsync: updateMutateAsyncMock, isPending: false },
    deletePendingOutflow: { mutateAsync: deleteMutateAsyncMock, isPending: false },
  }),
}));

vi.mock('@/hooks/useAttachments', () => ({
  useAttachments: () => ({
    attachments: [],
    isLoading: false,
    isUploading: false,
    uploadAttachment: vi.fn(),
    removeAttachment: vi.fn(),
    downloadAttachment: vi.fn(),
  }),
}));

vi.mock('@/components/attachments', () => ({
  AttachmentRail: () => <div data-testid="attachment-rail" />,
  AttachmentViewer: () => null,
}));

vi.mock('@/components/SearchableSupplierSelector', () => ({
  SearchableSupplierSelector: () => <div data-testid="supplier-selector" />,
}));

vi.mock('@/components/banking/SearchableAccountSelector', () => ({
  SearchableAccountSelector: () => <div data-testid="account-selector" />,
}));

vi.mock('@/components/ui/sheet', () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function makeExpense(overrides: Partial<PendingOutflow> = {}): PendingOutflow {
  return {
    id: 'outflow-1',
    restaurant_id: 'rest-1',
    vendor_name: 'Vendor One',
    payment_method: 'other',
    amount: 42.5,
    issue_date: '2005-12-03',
    category_id: null,
    due_date: null,
    notes: null,
    reference_number: null,
    status: 'pending',
    linked_bank_transaction_id: null,
    ...overrides,
  } as PendingOutflow;
}

describe('EditExpenseSheet invoice date check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(INSTANT));
    mockRestaurantContext.selectedRestaurant = {
      restaurant: { timezone: 'America/Los_Angeles' },
    };
    updateMutateAsyncMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('labels the date input', () => {
    render(<EditExpenseSheet expense={makeExpense()} open onOpenChange={vi.fn()} />);

    expect(screen.getByLabelText('Date')).toHaveValue('2005-12-03');
  });

  it('shows no note and saves with no dialog when the old date is unchanged', async () => {
    const onOpenChange = vi.fn();
    render(<EditExpenseSheet expense={makeExpense()} open onOpenChange={onOpenChange} />);

    expect(screen.queryByText(/years ago/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateMutateAsyncMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(updateMutateAsyncMock).toHaveBeenCalledWith({
      id: 'outflow-1',
      input: expect.objectContaining({ issue_date: '2005-12-03' }),
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('shows the note and opens the dialog when the date changes to an old date', async () => {
    render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2005-12-04' } });

    expect(screen.getByText(/dated Dec 4, 2005, 21 years ago/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(updateMutateAsyncMock).not.toHaveBeenCalled();
  });

  it('does not crash when the user types the year digit by digit', () => {
    render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '0002-12-03' } });

    expect(screen.getByText(/dated 0002-12-03,/)).toBeInTheDocument();
    expect(screen.getByLabelText('Date')).toBeInTheDocument();
  });

  it('saves the changed date when the user clicks Keep in the dialog', async () => {
    const onOpenChange = vi.fn();
    render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={onOpenChange} />,
    );

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2005-12-04' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep Dec 4, 2005' }));

    await waitFor(() => expect(updateMutateAsyncMock).toHaveBeenCalledTimes(1));
    expect(updateMutateAsyncMock).toHaveBeenCalledWith({
      id: 'outflow-1',
      input: expect.objectContaining({ issue_date: '2005-12-04' }),
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('saves the suggested date when the user clicks Use in the dialog', async () => {
    render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2005-12-04' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use Dec 4, 2026' }));

    await waitFor(() => expect(updateMutateAsyncMock).toHaveBeenCalledTimes(1));
    expect(updateMutateAsyncMock).toHaveBeenCalledWith({
      id: 'outflow-1',
      input: expect.objectContaining({ issue_date: '2026-12-04' }),
    });
  });

  it('puts the suggested date in the form when the save with Use fails', async () => {
    updateMutateAsyncMock.mockRejectedValueOnce(new Error('Update failed'));
    render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2005-12-04' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use Dec 4, 2026' }));

    await waitFor(() => expect(screen.getByLabelText('Date')).toHaveValue('2026-12-04'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('checks the date again on Save after local midnight', async () => {
    render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    // On 2026-12-10 (restaurant day) this date is exactly one year old: a note, no confirm.
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2025-12-10' } });
    expect(screen.queryByText(/Check the year/)).not.toBeInTheDocument();

    // The restaurant day changes to 2026-12-11 with no new render.
    vi.setSystemTime(new Date('2026-12-12T03:00:00Z'));
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(updateMutateAsyncMock).not.toHaveBeenCalled();
  });

  it('closes the dialog when the form date resets to a date that needs no confirm', async () => {
    const { rerender } = render(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2005-12-04' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    // A new expense object runs the populate effect, which restores the saved date.
    rerender(
      <EditExpenseSheet expense={makeExpense({ issue_date: '2026-12-01' })} open onOpenChange={vi.fn()} />,
    );

    await waitFor(() => expect(screen.getByLabelText('Date')).toHaveValue('2026-12-01'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
