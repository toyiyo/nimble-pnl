import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type FakeDoc = {
  lastAutoTable?: { finalY: number };
  text: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
};

const { docs, mockAutoTable } = vi.hoisted(() => {
  const docs: FakeDoc[] = [];
  // The line-item table ends at y = 120, the way jspdf-autotable sets lastAutoTable.
  const mockAutoTable = vi.fn<(doc: FakeDoc, options: { body?: string[][] }) => void>((doc) => {
    doc.lastAutoTable = { finalY: 120 };
  });
  return { docs, mockAutoTable };
});

vi.mock('jspdf', () => ({
  jsPDF: class {
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
    lastAutoTable?: { finalY: number };
    setFontSize = vi.fn();
    setFont = vi.fn();
    setPage = vi.fn();
    setTextColor = vi.fn();
    getNumberOfPages = vi.fn(() => 1);
    splitTextToSize = vi.fn((text: string) => [text]);
    text = vi.fn();
    save = vi.fn();
    constructor() {
      docs.push(this);
    }
  },
}));

vi.mock('jspdf-autotable', () => ({ default: mockAutoTable }));

import { exportPurchaseOrderToPDF } from '@/utils/purchaseOrderExport';
import type { PurchaseOrderLine, PurchaseOrderViewModel } from '@/types/purchaseOrder';

const LINE: PurchaseOrderLine = {
  id: 'line-1',
  purchase_order_id: 'po-1',
  product_id: 'prod-1',
  supplier_id: 'sup-1',
  item_name: 'Tomatoes',
  sku: 'TOM-1',
  unit_label: 'case',
  unit_cost: 25,
  quantity: 6,
  line_total: 150,
  received_quantity: 0,
  notes: null,
  created_at: '2026-03-10T12:00:00',
  updated_at: '2026-03-10T12:00:00',
};

const PO: PurchaseOrderViewModel = {
  id: 'po-1',
  restaurant_id: 'rest-1',
  po_number: 'PO-001',
  supplier_id: 'sup-1',
  location_id: null,
  status: 'DRAFT',
  budget: 200,
  total: 150,
  notes: null,
  created_by: null,
  // Local time (no zone), so the date is the same in each test time zone.
  created_at: '2026-03-10T12:00:00',
  updated_at: '2026-03-10T12:00:00',
  sent_at: null,
  closed_at: null,
  lines: [LINE],
  budgetRemaining: 50,
};

/** Export a copy of PO with the given lines. Return the body that the line-item table gets. */
function exportLineRows(lines: PurchaseOrderLine[]): string[][] | undefined {
  exportPurchaseOrderToPDF({ ...PO, lines }, 'Test Bistro', { 'sup-1': 'Fresh Farms' });
  expect(mockAutoTable).toHaveBeenCalledTimes(1);
  return mockAutoTable.mock.calls[0][1].body;
}

describe('exportPurchaseOrderToPDF', () => {
  beforeEach(() => {
    docs.length = 0;
    mockAutoTable.mockClear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 2, 10, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes the summary 10pt below the end of the line-item table', () => {
    exportPurchaseOrderToPDF(PO, 'Test Bistro', { 'sup-1': 'Fresh Farms' });

    expect(mockAutoTable).toHaveBeenCalledTimes(1);
    const doc = docs[0];
    // finalY 120 + 10 = 130 for the order total, then 136 for the budget line.
    expect(doc.text).toHaveBeenCalledWith('Order Total:', 140, 130);
    expect(doc.text).toHaveBeenCalledWith('$150.00', 190, 130, { align: 'right' });
    expect(doc.text).toHaveBeenCalledWith('Budget Remaining:', 140, 136);
    expect(doc.text).toHaveBeenCalledWith('$50.00', 190, 136, { align: 'right' });
    expect(doc.save).toHaveBeenCalledWith('PO_PO-001_20260310.pdf');
  });

  it('sends one table row per line with the supplier name', () => {
    exportPurchaseOrderToPDF(PO, 'Test Bistro', { 'sup-1': 'Fresh Farms' });

    expect(mockAutoTable.mock.calls[0][1].body).toEqual([['1', 'Tomatoes', 'Fresh Farms', 'case', '$25.00', '6', '$150.00']]);
  });

  it('sends an empty table body when the order has no lines', () => {
    expect(exportLineRows([])).toEqual([]);
  });

  it('writes Unknown when the line has no supplier or the supplier has no name', () => {
    const rows = exportLineRows([
      { ...LINE, id: 'line-2', item_name: 'Basil', supplier_id: null },
      { ...LINE, id: 'line-3', item_name: 'Garlic', supplier_id: 'sup-9' },
    ]);

    expect(rows).toEqual([
      ['1', 'Basil', 'Unknown', 'case', '$25.00', '6', '$150.00'],
      ['2', 'Garlic', 'Unknown', 'case', '$25.00', '6', '$150.00'],
    ]);
  });

  it('writes Unit when the line has no unit label', () => {
    const rows = exportLineRows([{ ...LINE, unit_label: null }]);

    expect(rows).toEqual([['1', 'Tomatoes', 'Fresh Farms', 'Unit', '$25.00', '6', '$150.00']]);
  });

  it('writes $0.00 for a zero unit cost and a zero line total', () => {
    const rows = exportLineRows([{ ...LINE, unit_cost: 0, quantity: 2, line_total: 0 }]);

    expect(rows).toEqual([['1', 'Tomatoes', 'Fresh Farms', 'case', '$0.00', '2', '$0.00']]);
  });
});
