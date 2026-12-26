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
  /** FALSE: the year was not over when the user made the package. */
  is_period_over: boolean;
  months: { month: string; is_closed: boolean }[];
  manifest: TaxManifestEntry[];
}

/** A package in the list of the period. A locked package stays. */
export interface StoredTaxPackage extends TaxPackageHeader {
  locked_at: string | null;
}

export interface TaxPackagePage {
  rows: ReportRow[];
}

export interface LoadedTaxPackage {
  header: TaxPackageHeader;
  rows: Record<TaxSectionKey, ReportRow[]>;
}
