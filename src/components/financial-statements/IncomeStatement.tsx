import { StatementView, type StatementConfig, type StatementProps } from './shared/StatementView';

const CONFIG: StatementConfig = {
  type: 'income_statement',
  title: 'Income Statement',
  sections: [
    ['sales', 'Sales'],
    ['cogs', 'Cost of goods sold'],
    ['labor', 'Labor'],
    ['controllable', 'Costs you control'],
    ['non_controllable', 'Costs you do not control'],
    ['other', 'Interest and other items'],
  ],
  highlights: ['gross_profit', 'prime_cost', 'operating_income', 'net_income'],
  percentOf: 'net_sales',
};

export function IncomeStatement(props: StatementProps) {
  return <StatementView config={CONFIG} {...props} />;
}
