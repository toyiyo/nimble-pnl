import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { AddExpenseSheet } from '@/components/pending-outflows/AddExpenseSheet';
import type { ProcessExpenseInvoiceResponse } from '@/lib/invoiceDateCheck';

const toastSpy = vi.fn();
const createSupplierMock = vi.fn();
const mutateAsyncMock = vi.fn();
const uploadInvoiceMock = vi.fn();
const processInvoiceMock = vi.fn();
const updateInvoiceUploadMock = vi.fn();

// `2026-12-11T03:00:00Z` is 2026-12-10 in America/Los_Angeles.
const INSTANT = '2026-12-11T03:00:00Z';

const mockRestaurantContext = vi.hoisted(() => ({
  selectedRestaurant: null as { restaurant: { timezone?: string | null } } | null,
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => mockRestaurantContext,
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({
    toast: toastSpy,
  }),
}));

vi.mock('@/hooks/useSuppliers', () => ({
  useSuppliers: () => ({
    suppliers: [{ id: 'sup-1', name: 'Vendor One' }],
    createSupplier: createSupplierMock,
  }),
}));

vi.mock('@/hooks/usePendingOutflows', () => ({
  usePendingOutflowMutations: () => ({
    createPendingOutflow: {
      mutateAsync: mutateAsyncMock,
      isPending: false,
    },
  }),
}));

vi.mock('@/hooks/useExpenseInvoiceUpload', () => ({
  useExpenseInvoiceUpload: () => ({
    uploadInvoice: uploadInvoiceMock,
    processInvoice: processInvoiceMock,
    updateInvoiceUpload: updateInvoiceUploadMock,
    isUploading: false,
    isProcessing: false,
  }),
}));

vi.mock('@/components/SearchableSupplierSelector', () => ({
  SearchableSupplierSelector: ({
    onValueChange,
  }: {
    onValueChange: (value: string, isNew: boolean) => void;
  }) => (
    <div>
      <button type="button" onClick={() => onValueChange('New Supplier', true)}>
        Create Supplier
      </button>
      <button type="button" onClick={() => onValueChange('sup-1', false)}>
        Select Supplier
      </button>
    </div>
  ),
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

describe('AddExpenseSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(INSTANT));
    mockRestaurantContext.selectedRestaurant = {
      restaurant: { timezone: 'America/Los_Angeles' },
    };
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:preview');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a toast when supplier creation fails', async () => {
    createSupplierMock.mockRejectedValueOnce(new Error('Create failed'));

    render(<AddExpenseSheet open onOpenChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /enter manually/i }));
    fireEvent.click(screen.getByRole('button', { name: /create supplier/i }));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          description: expect.stringContaining('Failed to create supplier'),
          variant: 'destructive',
        })
      );
    });
  });

  it('shows a toast when expense creation fails', async () => {
    mutateAsyncMock.mockRejectedValueOnce(new Error('Create expense failed'));

    render(<AddExpenseSheet open onOpenChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /enter manually/i }));
    fireEvent.click(screen.getByRole('button', { name: /select supplier/i }));
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '12.34' } });
    fireEvent.click(screen.getByRole('button', { name: /save expense/i }));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          description: expect.stringContaining('Failed to create expense'),
          variant: 'destructive',
        })
      );
    });
  });

  describe('invoice date check', () => {
    function ocrResult(overrides: Partial<ProcessExpenseInvoiceResponse>): ProcessExpenseInvoiceResponse {
      return {
        success: true,
        vendorName: 'Vendor One',
        invoiceNumber: 'INV-1',
        invoiceDate: '2026-12-01',
        dueDate: null,
        totalAmount: 42.5,
        fieldConfidence: {} as ProcessExpenseInvoiceResponse['fieldConfidence'],
        invoiceDateRaw: null,
        dateCorrection: null,
        suggestedInvoiceDate: null,
        ...overrides,
      };
    }

    async function uploadWith(result: ProcessExpenseInvoiceResponse) {
      uploadInvoiceMock.mockResolvedValueOnce({ id: 'upload-1' });
      processInvoiceMock.mockResolvedValueOnce(result);
      mutateAsyncMock.mockResolvedValue({ id: 'outflow-1' });
      const view = render(<AddExpenseSheet open onOpenChange={vi.fn()} />);
      const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' });
      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() => {
        expect(screen.getByLabelText('Invoice date')).toHaveValue(result.invoiceDate);
      });
      return view;
    }

    it('shows the note and the suggestion button for an OCR date of 2005', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2005-12-03' }));

      expect(screen.getByText(/dated Dec 3, 2005, 21 years ago/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Use Dec 3, 2026' })).toBeInTheDocument();
    });

    it('opens the confirm dialog on save and does not save', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2005-12-03' }));

      fireEvent.click(screen.getByRole('button', { name: /save expense/i }));

      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      expect(mutateAsyncMock).not.toHaveBeenCalled();
    });

    it('saves the suggested date when the user clicks Use in the dialog', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2005-12-03' }));

      fireEvent.click(screen.getByRole('button', { name: /save expense/i }));
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Use Dec 3, 2026' }));

      await waitFor(() => expect(mutateAsyncMock).toHaveBeenCalledTimes(1));
      expect(mutateAsyncMock).toHaveBeenCalledWith(expect.objectContaining({ issue_date: '2026-12-03' }));
      await waitFor(() =>
        expect(updateInvoiceUploadMock).toHaveBeenCalledWith(
          'upload-1',
          expect.objectContaining({ invoice_date: '2026-12-03' }),
        ),
      );
    });

    it('keeps the dialog buttons disabled until the invoice upload update ends', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2005-12-03' }));
      let finishUpdate: (value: null) => void = () => {};
      updateInvoiceUploadMock.mockReturnValueOnce(
        new Promise<null>((resolve) => {
          finishUpdate = resolve;
        }),
      );

      fireEvent.click(screen.getByRole('button', { name: /save expense/i }));
      const dialog = await screen.findByRole('alertdialog');
      const keep = within(dialog).getByRole('button', { name: 'Keep Dec 3, 2005' });
      fireEvent.click(keep);

      await waitFor(() => expect(updateInvoiceUploadMock).toHaveBeenCalledTimes(1));
      expect(keep).toBeDisabled();
      fireEvent.click(keep);
      expect(mutateAsyncMock).toHaveBeenCalledTimes(1);

      finishUpdate(null);
      await waitFor(() => expect(keep).not.toBeDisabled());
    });

    it('puts the suggested date in the form when the save with Use fails', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2005-12-03' }));
      mutateAsyncMock.mockRejectedValueOnce(new Error('Create expense failed'));

      fireEvent.click(screen.getByRole('button', { name: /save expense/i }));
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Use Dec 3, 2026' }));

      await waitFor(() => expect(screen.getByLabelText('Invoice date')).toHaveValue('2026-12-03'));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('keeps the OCR date when the restaurant time zone loads later', async () => {
      const view = await uploadWith(ocrResult({ invoiceDate: '2026-11-20' }));
      mockRestaurantContext.selectedRestaurant = { restaurant: { timezone: 'America/New_York' } };

      view.rerender(<AddExpenseSheet open onOpenChange={vi.fn()} />);

      expect(screen.getByLabelText('Invoice date')).toHaveValue('2026-11-20');
    });

    it('saves the OCR date when the user clicks Keep in the dialog', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2005-12-03' }));

      fireEvent.click(screen.getByRole('button', { name: /save expense/i }));
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keep Dec 3, 2005' }));

      await waitFor(() => expect(mutateAsyncMock).toHaveBeenCalledTimes(1));
      expect(mutateAsyncMock).toHaveBeenCalledWith(expect.objectContaining({ issue_date: '2005-12-03' }));
    });

    it('saves a recent date with no dialog', async () => {
      await uploadWith(ocrResult({ invoiceDate: '2026-12-01' }));

      fireEvent.click(screen.getByRole('button', { name: /save expense/i }));

      await waitFor(() => expect(mutateAsyncMock).toHaveBeenCalledTimes(1));
      expect(mutateAsyncMock).toHaveBeenCalledWith(expect.objectContaining({ issue_date: '2026-12-01' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('shows the correction note and clears it when the user changes the date', async () => {
      await uploadWith(
        ocrResult({
          invoiceDate: '2025-12-03',
          invoiceDateRaw: '12/03/25',
          dateCorrection: { from: '2005-12-03', to: '2025-12-03', raw: '12/03/25' },
        }),
      );

      expect(screen.getByText('Year read as 2025 from “12/03/25”.')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Invoice date'), { target: { value: '2026-12-02' } });

      expect(screen.queryByText(/Year read as/)).not.toBeInTheDocument();
    });

    it('sets the default date to today in the restaurant time zone', () => {
      render(<AddExpenseSheet open onOpenChange={vi.fn()} />);

      fireEvent.click(screen.getByRole('button', { name: /enter manually/i }));

      expect(screen.getByLabelText('Invoice date')).toHaveValue('2026-12-10');
    });
  });
});
