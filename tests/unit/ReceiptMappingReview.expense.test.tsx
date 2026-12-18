/**
 * The review screen imports the receipt, then adds one expense for it when
 * the "Also add as expense" checkbox is on.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ReceiptMappingReview } from '@/components/ReceiptMappingReview';

const getReceiptDetails = vi.fn();
const bulkImportLineItems = vi.fn();
const mutateAsync = vi.fn();
const toastSpy = vi.fn();
const onImportComplete = vi.fn();

const baseDetails = {
  id: 'r-1',
  restaurant_id: 'rest-123',
  vendor_name: 'Sysco',
  total_amount: 29.96,
  purchase_date: '2026-05-10',
  file_hash: 'abc',
  created_at: '2026-05-10T00:00:00Z',
  file_name: 'r.pdf',
  status: 'mapped',
  pending_outflow_id: null,
  pending_outflow: null,
};

const baseItem = {
  id: 'item-1',
  receipt_id: 'r-1',
  raw_text: 'GULDENS MUSTARD PACKET',
  parsed_name: 'Guldens Mustard Packet',
  parsed_quantity: 1,
  parsed_unit: 'each',
  parsed_price: 29.96,
  parsed_sku: 'OLD-SKU',
  unit_price: 29.96,
  package_type: 'packet',
  size_value: 0.32,
  size_unit: 'oz',
  pack_quantity: 1,
  matched_product_id: 'product-1',
  confidence_score: 0.95,
  mapping_status: 'mapped',
  created_at: '2026-07-02T00:00:00Z',
  updated_at: '2026-07-02T00:00:00Z',
};

vi.mock('@/hooks/useReceiptImport', () => ({
  useReceiptImport: () => ({
    findSemanticDuplicate: vi.fn().mockResolvedValue(null),
    findDuplicateByHash: vi.fn().mockResolvedValue(null),
    getReceiptDetails,
    getReceiptLineItems: vi.fn().mockResolvedValue([{ ...baseItem }]),
    updateLineItemMapping: vi.fn().mockResolvedValue(true),
    bulkImportLineItems,
    isUploading: false,
    isProcessing: false,
  }),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: { restaurant_id: 'rest-123' },
  }),
}));

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasCapability: (cap: string) => cap === 'edit:pending_outflows',
    isResolved: true,
  }),
}));

vi.mock('@/hooks/useChartOfAccounts', () => ({
  useChartOfAccounts: () => ({
    accounts: [
      {
        id: 'acc-5100',
        account_code: '5100',
        account_name: 'Food Cost',
        account_type: 'cogs',
        account_subtype: 'food_cost',
        is_active: true,
      },
    ],
    loading: false,
  }),
}));

vi.mock('@/hooks/useCreateExpenseFromReceipt', () => ({
  useCreateExpenseFromReceipt: () => ({ mutateAsync, isPending: false }),
}));

vi.mock('@/hooks/useProducts', () => ({
  useProducts: () => ({ products: [{ id: 'product-1', name: 'Guldens Mustard Packet' }], isLoading: false }),
}));

vi.mock('@/hooks/useSuppliers', () => ({
  useSuppliers: () => ({ suppliers: [], createSupplier: vi.fn() }),
}));

vi.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: toastSpy }),
}));

function renderReview() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ReceiptMappingReview receiptId="r-1" onImportComplete={onImportComplete} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function turnOnExpense() {
  const checkbox = await screen.findByRole('checkbox', { name: /also add as expense/i });
  fireEvent.click(checkbox);
}

describe('ReceiptMappingReview — import and add expense', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getReceiptDetails.mockResolvedValue({ ...baseDetails });
    bulkImportLineItems.mockResolvedValue(true);
  });

  it('imports, then creates the expense, then shows one toast and completes', async () => {
    const calls: string[] = [];
    bulkImportLineItems.mockImplementation(async () => {
      calls.push('import');
      return true;
    });
    mutateAsync.mockImplementation(async () => {
      calls.push('expense');
      return 'po-1';
    });

    renderReview();
    await turnOnExpense();

    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    await waitFor(() => expect(onImportComplete).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['import', 'expense']);
    expect(mutateAsync).toHaveBeenCalledWith({
      receiptId: 'r-1',
      vendorName: 'Sysco',
      amount: 29.96,
      issueDate: '2026-05-10',
      categoryId: 'acc-5100',
      paymentMethod: 'other',
      referenceNumber: '',
    });
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Imported and added $29.96 to expenses' }),
    );
  });

  it('does not create an expense when the checkbox is off', async () => {
    renderReview();
    fireEvent.click(await screen.findByRole('button', { name: /import 1 item/i }));

    await waitFor(() => expect(onImportComplete).toHaveBeenCalledTimes(1));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('stops before the import when the expense fields are not valid', async () => {
    renderReview();
    await turnOnExpense();

    fireEvent.change(await screen.findByLabelText(/^amount$/i), { target: { value: '0' } });
    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Fix the expense fields before import.',
          variant: 'destructive',
        }),
      ),
    );
    expect(bulkImportLineItems).not.toHaveBeenCalled();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText('Enter an amount greater than zero.')).toBeInTheDocument();
  });

  it('does not create an expense when the import fails', async () => {
    bulkImportLineItems.mockResolvedValue(false);
    renderReview();
    await turnOnExpense();

    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    await waitFor(() => expect(bulkImportLineItems).toHaveBeenCalledTimes(1));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('refetches the details and shows the recovery path when the expense fails', async () => {
    mutateAsync.mockRejectedValue({ code: '42501' });
    renderReview();
    await turnOnExpense();
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledTimes(1));
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported' });

    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    expect(await screen.findByText('You do not have permission to add expenses.')).toBeInTheDocument();
    expect(getReceiptDetails).toHaveBeenCalledTimes(2);
    expect(onImportComplete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /save expense/i })).toBeInTheDocument();
  });

  it('marks the receipt imported when the expense and the refetch both fail', async () => {
    mutateAsync.mockRejectedValue(new Error('network'));
    renderReview();
    await turnOnExpense();
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledTimes(1));
    getReceiptDetails.mockResolvedValue(null);

    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    expect(await screen.findByRole('button', { name: /save expense/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^import/i })).not.toBeInTheDocument();
    expect(bulkImportLineItems).toHaveBeenCalledTimes(1);
  });

  it('saves the expense from the recovery path', async () => {
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported' });
    mutateAsync.mockResolvedValue('po-1');
    renderReview();

    fireEvent.click(await screen.findByRole('button', { name: /add as expense/i }));
    fireEvent.click(await screen.findByRole('button', { name: /save expense/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledTimes(2));
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Added $29.96 to expenses' }),
    );
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('keeps the imported state when the refetch returns the old status', async () => {
    // The status write failed after the stock import, so the server still has the old status.
    mutateAsync.mockRejectedValue(new Error('network'));
    renderReview();
    await turnOnExpense();
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    expect(await screen.findByRole('button', { name: /save expense/i })).toBeInTheDocument();
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /^import/i })).not.toBeInTheDocument();
    expect(bulkImportLineItems).toHaveBeenCalledTimes(1);
  });

  it('keeps the new expense link when the refetch after a save fails', async () => {
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported' });
    mutateAsync.mockResolvedValue('po-1');
    renderReview();

    fireEvent.click(await screen.findByRole('button', { name: /add as expense/i }));
    getReceiptDetails.mockResolvedValue(null);
    fireEvent.click(await screen.findByRole('button', { name: /save expense/i }));

    expect(await screen.findByText('Added to expenses · $29.96')).toBeInTheDocument();
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /save expense/i })).not.toBeInTheDocument();
  });

  it('does not put a saved expense on a different receipt that opened during the save', async () => {
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported' });
    let finishSave: (id: string) => void = () => {};
    mutateAsync.mockImplementation(() => new Promise<string>((resolve) => { finishSave = resolve; }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (id: string) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ReceiptMappingReview receiptId={id} onImportComplete={onImportComplete} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(view('r-1'));

    fireEvent.click(await screen.findByRole('button', { name: /add as expense/i }));
    fireEvent.click(await screen.findByRole('button', { name: /save expense/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));

    // Receipt r-2 opens in the same review while r-1's save runs.
    getReceiptDetails.mockResolvedValue({ ...baseDetails, id: 'r-2', status: 'imported', total_amount: 12 });
    rerender(view('r-2'));
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledWith('r-2'));
    getReceiptDetails.mockResolvedValue(null);
    finishSave('po-1');

    await waitFor(() => expect(toastSpy).toHaveBeenCalled());
    expect(screen.queryByText(/added to expenses ·/i)).not.toBeInTheDocument();
  });

  it('keeps the import warning in the toast when the import is partial', async () => {
    bulkImportLineItems.mockResolvedValue('partial');
    mutateAsync.mockResolvedValue('po-1');
    renderReview();
    await turnOnExpense();

    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));

    await waitFor(() => expect(onImportComplete).toHaveBeenCalledTimes(1));
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Added $29.96 to expenses. The import has warnings.',
        variant: 'destructive',
      }),
    );
  });

  it('creates the expense but does not close a different receipt that opened during the import', async () => {
    let finishImport: (v: boolean) => void = () => {};
    bulkImportLineItems.mockImplementation(() => new Promise<boolean>((resolve) => { finishImport = resolve; }));
    mutateAsync.mockResolvedValue('po-1');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (id: string) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ReceiptMappingReview receiptId={id} onImportComplete={onImportComplete} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(view('r-1'));
    await turnOnExpense();
    fireEvent.click(await screen.findByRole('button', { name: /import \+ add expense/i }));
    await waitFor(() => expect(bulkImportLineItems).toHaveBeenCalledWith('r-1'));

    // Receipt r-2 opens in the same review while r-1 imports.
    getReceiptDetails.mockResolvedValue({ ...baseDetails, id: 'r-2' });
    rerender(view('r-2'));
    await waitFor(() => expect(getReceiptDetails).toHaveBeenCalledWith('r-2'));
    finishImport(true);

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ receiptId: 'r-1' })));
    await waitFor(() => expect(toastSpy).toHaveBeenCalled());
    expect(onImportComplete).not.toHaveBeenCalled();
    expect(screen.queryByText(/added to expenses ·/i)).not.toBeInTheDocument();
  });

  it('lets the user pick a vendor after import when the vendor is blank', async () => {
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported', vendor_name: null });
    renderReview();

    fireEvent.click(await screen.findByRole('button', { name: /add as expense/i }));
    fireEvent.click(await screen.findByRole('button', { name: /save expense/i }));

    const vendor = (await screen.findByText('Select or create supplier...')).closest('button');
    expect(await screen.findByText('Enter a vendor name.')).toBeInTheDocument();
    expect(vendor).toHaveAttribute('aria-invalid', 'true');
    expect(vendor).toHaveAttribute('aria-describedby', 'receipt-expense-vendor-error');
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('keeps the vendor read-only after import when the vendor is set', async () => {
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported' });
    renderReview();

    expect(await screen.findByRole('button', { name: /add as expense/i })).toBeInTheDocument();
    expect(screen.queryByText('Select or create supplier...')).not.toBeInTheDocument();
  });

  it('links the date error to the purchase date control', async () => {
    getReceiptDetails.mockResolvedValue({ ...baseDetails, status: 'imported', purchase_date: null });
    renderReview();

    fireEvent.click(await screen.findByRole('button', { name: /add as expense/i }));
    fireEvent.click(await screen.findByRole('button', { name: /save expense/i }));

    expect(await screen.findByText('Enter a purchase date.')).toBeInTheDocument();
    const dateButton = screen.getByRole('button', { name: /select purchase date/i });
    expect(dateButton).toHaveAttribute('aria-invalid', 'true');
    expect(dateButton).toHaveAttribute('aria-describedby', 'receipt-expense-date-error');
  });
});
