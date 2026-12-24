import { StatementView, type StatementConfig, type StatementProps } from './shared/StatementView';

const CONFIG: StatementConfig = {
  type: 'balance_sheet',
  title: 'Balance Sheet',
  sections: [
    ['assets', 'Assets'],
    ['liabilities', 'Liabilities'],
    ['equity', 'Equity'],
  ],
  check: 'balance_sheet_difference',
  highlights: ['total_assets', 'total_liabilities_and_equity'],
  balance: true,
};

export function BalanceSheet(props: StatementProps) {
  return <StatementView config={CONFIG} {...props} />;
}
