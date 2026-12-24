import * as XLSX from 'xlsx';
import { cellValue, NOT_OVER_WARNING, safeText, TAX_PACKAGE_SECTIONS, type CellValue, type TaxSection } from './sections';
import type { LoadedTaxPackage, TaxManifestEntry } from './types';

const MONEY_FORMAT = '#,##0.00;-#,##0.00';

function heading(pkg: LoadedTaxPackage, title: string): CellValue[][] {
  const { restaurant_name, period_start, period_end } = pkg.header;
  return [[safeText(restaurant_name)], [title], [`${period_start} to ${period_end}`], []];
}

function sectionSheet(pkg: LoadedTaxPackage, section: TaxSection, entry: TaxManifestEntry): XLSX.WorkSheet {
  const top = heading(pkg, section.title);
  if (entry.status === 'not_available') {
    return XLSX.utils.aoa_to_sheet([...top, [`Not available: ${entry.reason}`]]);
  }
  const rows = pkg.rows[section.key];
  const grid = [...top, section.columns.map((column) => column.header), ...rows.map((row) => section.columns.map((column) => cellValue(row, column)))];
  const sheet = XLSX.utils.aoa_to_sheet(grid);
  section.columns.forEach((column, c) => {
    if (column.kind !== 'money') return;
    for (let r = top.length + 1; r < grid.length; r += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
      if (cell?.t === 'n') cell.z = MONEY_FORMAT;
    }
  });
  sheet['!cols'] = section.columns.map((column) => ({ wch: column.kind === 'money' ? 16 : 24 }));
  return sheet;
}

/** The Excel file: a contents sheet, then one sheet for each section. */
export function buildTaxWorkbook(pkg: LoadedTaxPackage): Uint8Array {
  const book = XLSX.utils.book_new();
  const entries = new Map(pkg.header.manifest.map((entry) => [entry.section, entry]));
  const contents: CellValue[][] = [...heading(pkg, 'Contents of the tax package'), ['Section', 'State', 'Reason', 'Rows']];
  for (const section of TAX_PACKAGE_SECTIONS) {
    const entry = entries.get(section.key)!;
    contents.push(entry.status === 'ready' ? [section.title, 'Ready', '', entry.row_count] : [section.title, 'Not available', entry.reason]);
  }
  if (!pkg.header.is_period_over) contents.push([], [NOT_OVER_WARNING]);
  contents.push([], ['Month', 'State'], ...pkg.header.months.map((month) => [month.month, month.is_closed ? 'Closed' : 'Open']));
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(contents), 'Contents');
  for (const section of TAX_PACKAGE_SECTIONS) {
    XLSX.utils.book_append_sheet(book, sectionSheet(pkg, section, entries.get(section.key)!), section.sheetName);
  }
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }));
}
