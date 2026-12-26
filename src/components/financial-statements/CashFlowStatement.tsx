import { StatementView, type StatementConfig, type StatementProps } from './shared/StatementView';

const CONFIG: StatementConfig = {
  type: 'cash_flow',
  title: 'Cash Flow Statement',
  sections: [
    ['operating', 'Operating activities'],
    ['investing', 'Investing activities'],
    ['financing', 'Financing activities'],
    ['cash', 'Cash'],
  ],
  check: 'cash_difference',
  highlights: ['net_change', 'closing_cash'],
  ledgerNote: 'The cash flow counts only the entries that also change a cash account',
};

export function CashFlowStatement(props: StatementProps) {
  return <StatementView config={CONFIG} {...props} />;
}
