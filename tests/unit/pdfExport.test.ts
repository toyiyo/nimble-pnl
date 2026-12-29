import { describe, it, expect, vi, beforeEach } from 'vitest';

type AutoTableOptions = { startY?: number; body?: string[][] };
type FakeDoc = {
  lastAutoTable?: { finalY: number };
  text: ReturnType<typeof vi.fn>;
  addPage: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
};

const { docs, finalYs, mockAutoTable } = vi.hoisted(() => {
  const docs: FakeDoc[] = [];
  const finalYs: number[] = [];
  // Each table "ends" at the next queued finalY, the way jspdf-autotable sets lastAutoTable.
  const mockAutoTable = vi.fn((doc: FakeDoc, options: AutoTableOptions) => {
    doc.lastAutoTable = { finalY: finalYs.shift() ?? options.startY ?? 0 };
  });
  return { docs, finalYs, mockAutoTable };
});

vi.mock('jspdf', () => ({
  jsPDF: class {
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
    lastAutoTable?: { finalY: number };
    setFontSize = vi.fn();
    setFont = vi.fn();
    setPage = vi.fn();
    getNumberOfPages = vi.fn(() => 1);
    text = vi.fn();
    addPage = vi.fn();
    save = vi.fn();
    constructor() {
      docs.push(this);
    }
  },
}));

vi.mock('jspdf-autotable', () => ({ default: mockAutoTable }));

import { generateFinancialReportPDF } from '@/utils/pdfExport';
import type { PDFExportOptions } from '@/utils/pdfExport';

function startYOfCall(index: number): number | undefined {
  return mockAutoTable.mock.calls[index][1].startY;
}

/** Make a report with no metrics, so the main table is the first table. Return the body of that table. */
function mainTableBody(data: PDFExportOptions['data']): string[][] | undefined {
  generateFinancialReportPDF({
    title: 'Income Statement',
    restaurantName: 'Test Bistro',
    data,
    filename: 'report.pdf',
  });
  expect(mockAutoTable).toHaveBeenCalledTimes(1);
  return mockAutoTable.mock.calls[0][1].body;
}

describe('generateFinancialReportPDF', () => {
  beforeEach(() => {
    docs.length = 0;
    finalYs.length = 0;
    mockAutoTable.mockClear();
  });

  it('starts each table 10pt below the end of the table before it', () => {
    // metrics table, main table, section A, section B
    finalYs.push(90, 140, 200, 230);

    generateFinancialReportPDF({
      title: 'Income Statement',
      restaurantName: 'Test Bistro',
      dateRange: 'Mar 1 - Mar 31, 2026',
      metrics: [{ label: 'Net margin', value: '12%' }],
      data: [
        { label: 'Revenue', amount: 1000 },
        { label: 'Food', amount: 300, indent: 1 },
      ],
      additionalSections: [
        { title: 'Section A', data: [{ label: 'Cash', amount: 50 }] },
        { title: 'Section B', data: [{ label: 'Card', amount: 75 }] },
      ],
      filename: 'income.pdf',
    });

    expect(mockAutoTable).toHaveBeenCalledTimes(4);
    // Metrics table: 20 + 8 + 6 + 10 + 6 = 50.
    expect(startYOfCall(0)).toBe(50);
    // Main table: metrics finalY 90 + 10.
    expect(startYOfCall(1)).toBe(100);
    expect(mockAutoTable.mock.calls[1][1].body).toEqual([
      ['Revenue', '$1,000.00'],
      ['  Food', '$300.00'],
    ]);
    // Section A: main finalY 140 + 10, then 6 for the section title.
    expect(startYOfCall(2)).toBe(156);
    // Section B: section A finalY 200 + 10 + 6.
    expect(startYOfCall(3)).toBe(216);

    const doc = docs[0];
    expect(doc.text).toHaveBeenCalledWith('Section A', 14, 150);
    expect(doc.text).toHaveBeenCalledWith('Section B', 14, 210);
    expect(doc.addPage).not.toHaveBeenCalled();
    expect(doc.save).toHaveBeenCalledWith('income.pdf');
  });

  it('adds a page when the previous table ends low on the page', () => {
    // main table, section A, section B
    finalYs.push(120, 260, 60);

    generateFinancialReportPDF({
      title: 'Balance Sheet',
      restaurantName: 'Test Bistro',
      asOfDate: 'As of Mar 31, 2026',
      data: [{ label: 'Assets', amount: 500 }],
      additionalSections: [
        { title: 'Section A', data: [{ label: 'Cash', amount: 50 }] },
        { title: 'Section B', data: [{ label: 'Card', amount: 75 }] },
      ],
      filename: 'balance.pdf',
    });

    // Main table: no metrics, so 20 + 8 + 6 + 10 = 44.
    expect(startYOfCall(0)).toBe(44);
    expect(startYOfCall(1)).toBe(136);
    // Section A ends at 260, so 270 > 250 and section B starts on a new page.
    const doc = docs[0];
    expect(doc.addPage).toHaveBeenCalledTimes(1);
    expect(doc.text).toHaveBeenCalledWith('Section B', 14, 20);
    expect(startYOfCall(2)).toBe(26);
  });

  it('sends an empty main table body when the data is empty', () => {
    expect(mainTableBody([])).toEqual([]);
  });

  it('writes $0.00 for 0, an empty cell for no amount, and a minus sign for a negative amount', () => {
    const body = mainTableBody([
      { label: 'Comps', amount: 0 },
      { label: 'Expenses' },
      { label: 'Refunds', amount: -12.5 },
    ]);

    // The code checks `amount !== undefined`, so 0 is formatted and an omitted amount is not.
    expect(body).toEqual([
      ['Comps', '$0.00'],
      ['Expenses', ''],
      ['Refunds', '-$12.50'],
    ]);
  });
});
