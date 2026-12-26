import * as XLSX from 'xlsx';
import { buildTaxPdf } from './pdf';
import type { LoadedTaxPackage } from './types';
import { buildTaxWorkbook } from './workbook';

export interface TaxArchive {
  fileName: string;
  bytes: Uint8Array;
}

/** One ZIP file with the Excel file and the PDF file. `xlsx` has the ZIP writer. */
export function buildTaxArchive(pkg: LoadedTaxPackage): TaxArchive {
  const { restaurant_name, period_start, period_end } = pkg.header;
  const slug = restaurant_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'restaurant';
  const base = `tax-package-${slug}-${period_start}-to-${period_end}`;
  const zip = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(zip, `/${base}.xlsx`, buildTaxWorkbook(pkg));
  XLSX.CFB.utils.cfb_add(zip, `/${base}.pdf`, buildTaxPdf(pkg));
  const bytes = XLSX.CFB.write(zip, { fileType: 'zip', type: 'array', compression: true });
  return { fileName: `${base}.zip`, bytes: new Uint8Array(bytes as ArrayLike<number>) };
}
