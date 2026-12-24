import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { statements } from '../fixtures/ledgerStatements';
import { IncomeStatement } from '@/components/financial-statements/IncomeStatement';
import { BalanceSheet } from '@/components/financial-statements/BalanceSheet';
import { CashFlowStatement } from '@/components/financial-statements/CashFlowStatement';
import { TrialBalance } from '@/components/financial-statements/TrialBalance';
import { OperationsView } from '@/components/financial-statements/OperationsView';
import { ledgerQueryFor } from '@/components/financial-statements/shared/ledgerSelection';
import { generalLedgerCsv, statementCsv } from '@/components/financial-statements/shared/statementExport';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('@/hooks/useRestaurant', () => ({ useRestaurant: () => ({ data: { name: 'Test' } }) }));
vi.mock('@/hooks/useRevenueBreakdown', () => ({ useRevenueBreakdown: () => ({ data: { totals: { net_revenue: 1111 } }, isLoading: false, error: null }) }));
vi.mock('@/hooks/useFoodCosts', () => ({ useFoodCosts: () => ({ totalCost: 222, isLoading: false, error: null, capped: false }) }));
vi.mock('@/hooks/useLaborCostsFromTimeTracking', () => ({ useLaborCostsFromTimeTracking: () => ({ totalCost: 333, isLoading: false, error: null, capped: false }) }));
const { canSeePay } = vi.hoisted(() => ({ canSeePay: vi.fn(() => true) }));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => canSeePay(), isResolved: true }) }));

const props = { restaurantId: 'r1', dateFrom: new Date(2026, 2, 1), dateTo: new Date(2026, 2, 31, 23, 59, 59) };
const show = (ui: ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>);
const ledgerRow = {
  account_id: 'id-6000', account_code: '6000', account_name: 'Wages', journal_entry_id: 'e1', line_id: 'l1', entry_number: 'JE-1',
  entry_date: '2026-03-31', description: 'Test payroll line', reference_type: 'test', reference_id: null, debit: 401, credit: 0,
  running_balance: 401, segment_id: null, entry_source: 'user', entry_kind: 'standard', total_count: 1,
};
let data = statements;
beforeEach(() => {
  data = statements;
  canSeePay.mockReturnValue(true);
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => ({ data: fn === 'get_general_ledger' ? [ledgerRow] : data, error: null }));
});

describe('income statement', () => {
  it('shows the sections in order, and prime cost', async () => {
    show(<IncomeStatement {...props} />);
    await screen.findByText('Net income');
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Sales', 'Cost of goods sold', 'Labor', 'Costs you control', 'Costs you do not control', 'Interest and other items']);
    expect(screen.getByText('Prime cost')).toBeInTheDocument();
  });

  it('shows no estimate row', async () => {
    show(<IncomeStatement {...props} />);
    await screen.findByText('Net income');
    expect(screen.queryByText(/from tracking|unposted|Uncategorized Expenses/i)).not.toBeInTheDocument();
  });

  it('shows the uncategorized notice with a count, an amount and a link', async () => {
    show(<IncomeStatement {...props} />);
    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('2 bank transactions');
    expect(notice).toHaveTextContent('$245.00');
    expect(within(notice).getByRole('link')).toHaveAttribute('href', '/banking');
  });

  it('hides the notice when each line has a category', async () => {
    data = { ...statements, uncategorized: { txn_count: 0, inflow: 0, outflow: 0, total_amount: 0 } };
    show(<IncomeStatement {...props} />);
    await screen.findByText('Net income');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('marks an inactive account', async () => {
    show(<IncomeStatement {...props} />);
    expect(await screen.findByTestId('line-id-6010')).toHaveTextContent('Inactive');
    expect(screen.getByTestId('line-id-6000')).not.toHaveTextContent('Inactive');
  });

  it('opens the general ledger lines of a number', async () => {
    show(<IncomeStatement {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /6000 Wages/ }));
    expect(await screen.findByText('Test payroll line')).toBeInTheDocument();
    expect(rpc).toHaveBeenLastCalledWith('get_general_ledger', expect.objectContaining({
      p_account_id: 'id-6000', p_start: '2026-03-01', p_end: '2026-03-31', p_offset: 0,
    }));
  });

  it('shows an error and not a zero', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'no access' } });
    show(<IncomeStatement {...props} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('no access');
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
  });

  it('shows a dash for the percent when sales are zero', async () => {
    data = { ...statements, income_statement: statements.income_statement.map((l) => (l.line_key === 'net_sales' ? { ...l, amount: 0 } : l)) };
    show(<IncomeStatement {...props} />);
    expect(await screen.findByTestId('line-net_income')).toHaveTextContent('—');
  });
});

describe('empty ledger', () => {
  it('says that the period has no lines', async () => {
    data = { ...statements, income_statement: statements.income_statement.filter((l) => l.line_type === 'total') };
    show(<IncomeStatement {...props} />);
    expect(await screen.findByText(/no lines for this statement/)).toBeInTheDocument();
  });
});

describe('balance sheet', () => {
  it('shows the true sign, and this year on its own line', async () => {
    show(<BalanceSheet {...props} />);
    expect(await screen.findByTestId('line-id-1510')).toHaveTextContent('-$40.00');
    expect(screen.getByTestId('line-id-3003')).toHaveTextContent('-$150.00');
    expect(screen.getByTestId('line-retained_earnings_prior')).toHaveTextContent('-$400.00');
    expect(screen.getByTestId('line-current_year_net_income')).toHaveTextContent('-$76.00');
  });

  it('opens all lines up to the end date', async () => {
    show(<BalanceSheet {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /2500 Test Loan/ }));
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('get_general_ledger', expect.objectContaining({ p_start: '1900-01-01', p_end: '2026-03-31' })));
  });

  it('warns when the books do not balance', async () => {
    data = { ...statements, checks: { ...statements.checks, balance_sheet_difference: 12 } };
    show(<BalanceSheet {...props} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('$12.00');
  });
});

describe('trial balance', () => {
  it('opens a cost account from the start of the fiscal year', async () => {
    show(<TrialBalance {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /6000 Wages/ }));
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('get_general_ledger', expect.objectContaining({ p_start: '2026-01-01' })));
  });

  it('shows the earlier years on one line, and opens their income lines', async () => {
    show(<TrialBalance {...props} />);
    const line = await screen.findByRole('button', { name: /^Retained earnings/ });
    expect(line).toHaveTextContent('$404.00');
    fireEvent.click(line);
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('get_general_ledger', expect.objectContaining({
      p_start: '1900-01-01', p_end: '2025-12-31', p_account_ids: ['id-4000', 'id-9000', 'id-old'],
    })));
  });
});

describe('cash flow', () => {
  it('shows the three sections and warns on a difference', async () => {
    data = { ...statements, checks: { ...statements.checks, cash_difference: 7 } };
    show(<CashFlowStatement {...props} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('$7.00');
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Operating activities', 'Investing activities', 'Financing activities', 'Cash']);
  });
});

describe('operations view', () => {
  it('shows register sales, inventory usage and labor as estimates', () => {
    show(<OperationsView {...props} />);
    expect(screen.getByText('Estimates, not the books')).toBeInTheDocument();
    for (const amount of ['$1,111.00', '$222.00', '$333.00']) expect(screen.getByText(amount)).toBeInTheDocument();
  });

  it('hides the labor amount from a role that cannot see pay rates', () => {
    canSeePay.mockReturnValue(false);
    show(<OperationsView {...props} />);
    expect(screen.queryByText('$333.00')).not.toBeInTheDocument();
  });
});

describe('ledgerQueryFor', () => {
  const income = statements.account_ids.income;
  const query = (type: 'income_statement' | 'balance_sheet' | 'cash_flow', key: string) => {
    const lines = statements[type];
    return ledgerQueryFor(lines.find((l) => l.line_key === key)!, lines, statements, 'r1', type === 'balance_sheet');
  };

  it.each([
    ['income_statement', 'net_sales', '2026-03-01', '2026-03-31', ['id-4000', 'id-4100']],
    ['income_statement', 'prime_cost', '2026-03-01', '2026-03-31', ['id-5000', 'id-6000']],
    ['income_statement', 'operating_income', '2026-03-01', '2026-03-31', ['id-4000', 'id-4100', 'id-5000', 'id-6000', 'id-6010', 'id-6020']],
    ['balance_sheet', 'total_assets', '1900-01-01', '2026-03-31', ['id-1000', 'id-1510']],
    ['balance_sheet', 'total_equity', '1900-01-01', '2026-03-31', ['id-3003', ...income]],
    ['balance_sheet', 'retained_earnings_prior', '1900-01-01', '2025-12-31', income],
    ['balance_sheet', 'current_year_net_income', '2026-01-01', '2026-03-31', income],
    ['cash_flow', 'net_financing', '2026-03-01', '2026-03-31', ['id-2500']],
    ['cash_flow', 'net_change', '2026-03-01', '2026-03-31', ['id-1000']],
    ['cash_flow', 'opening_cash', '1900-01-01', '2026-02-28', ['id-1000']],
    ['cash_flow', 'closing_cash', '1900-01-01', '2026-03-31', ['id-1000']],
  ] as const)('%s %s opens its accounts and dates', (type, key, start, end, accountIds) => {
    expect(query(type, key)).toEqual({ restaurantId: 'r1', start, end, accountIds });
  });

  it('has accounts for each total of each statement', () => {
    for (const type of ['income_statement', 'balance_sheet', 'cash_flow'] as const) {
      for (const l of statements[type].filter((x) => !x.account_id)) {
        expect(query(type, l.line_key).accountIds?.length, l.line_key).toBeGreaterThan(0);
      }
    }
  });
});

describe('CSV export', () => {
  it('holds each line with cents, and quotes a name with a comma', () => {
    const csv = statementCsv('Income Statement', 'Period', [{ ...statements.income_statement[0], account_name: 'Food, hot', amount: 1000.5 }]);
    expect(csv).toContain('4000,"Food, hot",1000.50');
  });

  it('holds the ledger lines with cents, and guards the text', () => {
    const csv = generalLedgerCsv([{ ...ledgerRow, description: '=1+1' }]);
    expect(csv.split('\r\n')).toEqual([
      'Account code,Account,Date,Entry,Description,Source,Debit,Credit,Balance',
      "6000,Wages,2026-03-31,JE-1,'=1+1,test,401.00,0.00,401.00",
    ]);
  });

  it('does not let a name start a formula', () => {
    const csv = statementCsv('Income Statement', 'Period', [{ ...statements.income_statement[0], account_name: '=1+1' }]);
    expect(csv).toContain("'=1+1");
  });
});
