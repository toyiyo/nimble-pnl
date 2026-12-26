import { useState } from 'react';
import Papa from 'papaparse';

import { useFinancialStatements } from '@/hooks/useFinancialStatements';
import { useRestaurant } from '@/hooks/useRestaurant';

import type { TrialBalanceAccount } from '../../../supabase/functions/_shared/accounting/ledgerReports';

import { periodLabel, toReportDate } from '@/lib/reportDates';
import { downloadCsvText } from '@/utils/csvExport';
import { generateFinancialReportPDF, generateStandardFilename } from '@/utils/pdfExport';
import { GeneralLedgerSheet } from './GeneralLedgerSheet';
import { computedEquityQuery, LEDGER_START, type LedgerSelection } from './shared/ledgerSelection';
import { LineRow } from './shared/LineRow';
import { csvText } from './shared/statementExport';
import { StatementFrame } from './shared/StatementFrame';
import type { StatementProps } from './shared/StatementView';

const AMOUNT_NAMES = ['Debit', 'Credit'];
const INCOME_TYPES = ['revenue', 'cogs', 'expense'];
const PRIOR_YEARS = 'retained_earnings_prior';
const accountLabel = (a: TrialBalanceAccount) => [a.account_code, a.account_name].filter(Boolean).join(' - ');

export function TrialBalance({ restaurantId, dateFrom, dateTo }: StatementProps) {
  const { data: statements, isLoading, error } = useFinancialStatements(restaurantId, dateFrom, dateTo);
  const { data: restaurant } = useRestaurant(restaurantId);
  const [selection, setSelection] = useState<LedgerSelection | null>(null);

  const accounts = statements?.trial_balance.accounts ?? [];
  const totalDebit = Number(statements?.trial_balance.total_debit ?? 0);
  const totalCredit = Number(statements?.trial_balance.total_credit ?? 0);
  const subtitle = periodLabel(dateFrom, dateTo, true);
  const filename = () => generateStandardFilename('trial-balance', restaurant?.name || 'restaurant', undefined, undefined, dateTo);
  const sides = (debit: number, credit: number): (number | null)[] => [Number(debit) || null, Number(credit) || null];

  const end = toReportDate(dateTo);
  const openLedger = (a: TrialBalanceAccount) => {
    if (!statements) return;
    const start = INCOME_TYPES.includes(a.account_type) ? statements.fiscal_year_start : LEDGER_START;
    setSelection({
      title: [a.account_code, a.account_name].filter(Boolean).join(' '),
      query: a.account_id
        ? { restaurantId, start, end, accountId: a.account_id }
        : computedEquityQuery(PRIOR_YEARS, statements, restaurantId),
    });
  };
  const openAll = () => setSelection({ title: 'All accounts', query: { restaurantId, start: LEDGER_START, end } });

  const exportCsv = () => downloadCsvText(Papa.unparse([
    ['Trial Balance'],
    [subtitle],
    ['Code', 'Name', 'Debit', 'Credit'],
    ...accounts.map((a) => [csvText(a.account_code), csvText(a.account_name), Number(a.debit_balance).toFixed(2), Number(a.credit_balance).toFixed(2)]),
    ['', 'Total', totalDebit.toFixed(2), totalCredit.toFixed(2)],
  ]), `${filename()}.csv`);

  const exportPdf = () => generateFinancialReportPDF({
    title: 'Trial Balance',
    restaurantName: restaurant?.name || 'Restaurant',
    asOfDate: subtitle,
    data: [
      { label: 'Debit balances', isBold: true },
      ...accounts.filter((a) => Number(a.debit_balance)).map((a) => ({ label: accountLabel(a), amount: Number(a.debit_balance), indent: 1 })),
      { label: 'Total debits', amount: totalDebit, isTotal: true },
      { label: 'Credit balances', isBold: true },
      ...accounts.filter((a) => Number(a.credit_balance)).map((a) => ({ label: accountLabel(a), amount: Number(a.credit_balance), indent: 1 })),
      { label: 'Total credits', amount: totalCredit, isTotal: true },
    ],
    filename: `${filename()}.pdf`,
  });

  return (
    <StatementFrame
      title="Trial Balance"
      subtitle={subtitle}
      isLoading={isLoading}
      error={error}
      statements={statements}
      difference={statements && Number(statements.checks.trial_balance_difference)}
      onExportCSV={exportCsv}
      onExportPDF={exportPdf}
    >
      <div>
        <div aria-hidden="true" className="flex justify-between px-3 pb-2 text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
          <span>Account</span>
          <span className="flex gap-2 sm:gap-4">
            <span className="w-20 sm:w-32 text-right">Debit</span>
            <span className="w-20 sm:w-32 text-right">Credit</span>
          </span>
        </div>
        {accounts.map((a) => (
          <LineRow
            key={a.account_id ?? PRIOR_YEARS}
            lineKey={a.account_id ?? PRIOR_YEARS}
            code={a.account_code}
            name={a.account_name}
            isActive={a.is_active}
            amountNames={AMOUNT_NAMES}
            amounts={sides(a.debit_balance, a.credit_balance)}
            onOpen={() => openLedger(a)}
          />
        ))}
        {accounts.length === 0 && <p className="px-3 py-2 text-[13px] text-muted-foreground">The ledger has no lines up to this date.</p>}
        <LineRow lineKey="total" code={null} name="Total" isActive={null} amountNames={AMOUNT_NAMES} amounts={[totalDebit, totalCredit]} variant="highlight" onOpen={openAll} />
      </div>
      {selection && <GeneralLedgerSheet selection={selection} onClose={() => setSelection(null)} />}
    </StatementFrame>
  );
}
