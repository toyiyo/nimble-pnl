import { subDays } from 'date-fns';

import type { FinancialStatements, GeneralLedgerQuery, StatementLine } from '../../../../supabase/functions/_shared/accounting/ledgerReports';

import { parseDateLocal } from '@/lib/dateUtils';
import { toReportDate } from '@/lib/reportDates';

/** A balance includes all lines to date. This start is before each ledger line. */
export const LEDGER_START = '1900-01-01';

export interface LedgerSelection {
  query: GeneralLedgerQuery;
  title: string;
  note?: string;
}

const dayBefore = (day: string) => toReportDate(subDays(parseDateLocal(day), 1));

/** The sections that each total adds up. */
const TOTAL_SECTIONS: Record<string, string[]> = {
  net_sales: ['sales'],
  total_cogs: ['cogs'],
  gross_profit: ['sales', 'cogs'],
  total_labor: ['labor'],
  prime_cost: ['cogs', 'labor'],
  total_controllable: ['controllable'],
  total_non_controllable: ['non_controllable'],
  operating_income: ['sales', 'cogs', 'labor', 'controllable', 'non_controllable'],
  total_other: ['other'],
  net_income: ['sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other'],
  total_assets: ['assets'],
  total_liabilities: ['liabilities'],
  total_equity: ['equity'],
  total_liabilities_and_equity: ['liabilities', 'equity'],
  net_operating: ['operating'],
  net_investing: ['investing'],
  net_financing: ['financing'],
};

/** The income accounts of the earlier years, or of this year. */
export function computedEquityQuery(
  key: 'retained_earnings_prior' | 'current_year_net_income', statements: FinancialStatements, restaurantId: string,
): GeneralLedgerQuery {
  const { end_date, fiscal_year_start, account_ids } = statements;
  const [start, end] = key === 'current_year_net_income'
    ? [fiscal_year_start, end_date]
    : [LEDGER_START, dayBefore(fiscal_year_start)];
  return { restaurantId, start, end, accountIds: account_ids.income };
}

/** The ledger lines behind a number of a statement. */
export function ledgerQueryFor(
  line: StatementLine, lines: StatementLine[], statements: FinancialStatements, restaurantId: string, balance = false,
): GeneralLedgerQuery {
  const { start_date, end_date, account_ids } = statements;
  const period = { restaurantId, start: balance ? LEDGER_START : start_date, end: end_date };
  if (line.account_id) return { ...period, accountId: line.account_id };
  switch (line.line_key) {
    case 'retained_earnings_prior':
    case 'current_year_net_income':
      return computedEquityQuery(line.line_key, statements, restaurantId);
    case 'net_change':
      return { ...period, accountIds: account_ids.cash };
    case 'opening_cash':
      return { restaurantId, start: LEDGER_START, end: dayBefore(start_date), accountIds: account_ids.cash };
    case 'closing_cash':
      return { restaurantId, start: LEDGER_START, end: end_date, accountIds: account_ids.cash };
    default: {
      const sections = TOTAL_SECTIONS[line.line_key] ?? [];
      const ids = lines.filter((l) => l.account_id && sections.includes(l.section)).map((l) => l.account_id!);
      return { ...period, accountIds: sections.includes('equity') ? [...ids, ...account_ids.income] : ids };
    }
  }
}
