import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { cellText, formatCount, isTotalRow, monthSummary, NOT_OVER_WARNING, TAX_PACKAGE_SECTIONS } from './sections';
import type { LoadedTaxPackage } from './types';

const MARGIN = 14;

/** The standard PDF fonts have only Latin characters. The Excel file keeps the exact text. */
// eslint-disable-next-line no-control-regex
const latin = (value: string) => value.replace(/[^\x00-\xff]/g, '?');

/** The PDF file: a contents page, then each section on a new page. */
export function buildTaxPdf(pkg: LoadedTaxPackage): Uint8Array {
  const { header, rows } = pkg;
  const doc = new jsPDF({ orientation: 'landscape', format: 'letter' });
  const entries = new Map(header.manifest.map((entry) => [entry.section, entry]));
  const period = `${header.period_start} to ${header.period_end}`;

  const title = (name: string) => {
    doc.setFontSize(14).setFont('helvetica', 'bold').text(name, MARGIN, 16);
    doc.setFontSize(9).setFont('helvetica', 'normal').text(latin(`${header.restaurant_name}, ${period}`), MARGIN, 22);
  };

  title('Tax package');
  doc.text(monthSummary(header.months), MARGIN, 28);
  if (!header.is_period_over) doc.text(NOT_OVER_WARNING, MARGIN, 33);
  autoTable(doc, {
    startY: 38,
    head: [['Section', 'State']],
    body: TAX_PACKAGE_SECTIONS.map((section) => {
      const entry = entries.get(section.key)!;
      return [section.title, entry.status === 'ready' ? 'Ready' : `Not available: ${latin(entry.reason)}`];
    }),
  });

  for (const section of TAX_PACKAGE_SECTIONS) {
    const entry = entries.get(section.key)!;
    doc.addPage();
    title(section.title);
    if (entry.status === 'not_available') {
      doc.text(latin(`Not available: ${entry.reason}`), MARGIN, 32);
    } else if (section.excelOnly) {
      doc.text(`The Excel file has the ${formatCount(entry.row_count)} lines of this section.`, MARGIN, 32);
    } else {
      const data = rows[section.key];
      autoTable(doc, {
        startY: 28,
        head: [section.columns.map((column) => column.header)],
        body: data.map((row) => section.columns.map((column) => ({
          content: latin(cellText(row, column)),
          styles: isTotalRow(row) ? { fontStyle: 'bold' as const } : {},
        }))),
        styles: { fontSize: 8, cellPadding: 1.5 },
        columnStyles: Object.fromEntries(
          section.columns.map((column, index) => [index, { halign: column.kind === 'text' ? ('left' as const) : ('right' as const) }]),
        ),
      });
    }
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page).setFontSize(8).setFont('helvetica', 'normal');
    doc.text(`Page ${page} of ${pages}`, MARGIN, doc.internal.pageSize.getHeight() - 8);
  }
  return new Uint8Array(doc.output('arraybuffer'));
}
