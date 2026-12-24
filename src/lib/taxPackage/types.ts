/** The stored tax package. SQL: 20261226110400_tax_package.sql. */
export type TaxSectionKey =
  | 'adjusted_trial_balance' | 'trial_balance' | 'income_statement' | 'balance_sheet' | 'cash_flow' | 'general_ledger'
  | 'sales_tax' | 'tax_lines' | 'equipment' | 'loans' | 'bank_reconciliations';

/** One row of a report function, as JSON. */
export type ReportRow = Record<string, unknown>;

export interface TaxManifestEntry {
  section: TaxSectionKey;
  status: 'ready' | 'not_available';
  reason: string;
  page_count: number;
  row_count: number;
}

export interface TaxPackageHeader {
  id: string;
  restaurant_name: string;
  period_start: string;
  period_end: string;
  created_at: string;
  manifest: TaxManifestEntry[];
}

export interface TaxPackagePage {
  rows: ReportRow[];
}

export interface LoadedTaxPackage {
  header: TaxPackageHeader;
  rows: Record<TaxSectionKey, ReportRow[]>;
}
