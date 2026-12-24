import type { ReactElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { statements } from '../fixtures/ledgerStatements';
import { runFinancialStatementTool, monthlyPnlReport, type LedgerRpcClient } from '../../supabase/functions/_shared/accounting/ledgerReports';
import { IncomeStatement } from '@/components/financial-statements/IncomeStatement';
import { BalanceSheet } from '@/components/financial-statements/BalanceSheet';
import { CashFlowStatement } from '@/components/financial-statements/CashFlowStatement';
import { TrialBalance } from '@/components/financial-statements/TrialBalance';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('@/hooks/useRestaurant', () => ({ useRestaurant: () => ({ data: { name: 'Test' } }) }));

const from = new Date(2026, 2, 1);
const to = new Date(2026, 2, 31, 23, 59, 59, 999); // endOfMonth in the browser
const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
const show = (ui: ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>);

const pages = {
  income_statement: <IncomeStatement restaurantId="r1" dateFrom={from} dateTo={to} />,
  balance_sheet: <BalanceSheet restaurantId="r1" dateFrom={from} dateTo={to} />,
  cash_flow: <CashFlowStatement restaurantId="r1" dateFrom={from} dateTo={to} />,
};
const connector = async (type: string) =>
  (await runFinancialStatementTool({ rpc } as unknown as LedgerRpcClient, 'r1',
    { statement_type: type, start_date: '2026-03-01', end_date: '2026-03-31' })).data as Record<string, never> & { lines: { key: string; amount: number }[] };

beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: statements, error: null }); });

describe('the page and the connector show the same numbers', () => {
  it.each(Object.keys(pages) as (keyof typeof pages)[])('%s: each line is the same', async (type) => {
    show(pages[type]);
    const answer = await connector(type);
    expect(answer.lines).toHaveLength(statements[type].length);
    for (const line of answer.lines) {
      const row = await screen.findByTestId(`line-${line.key}`);
      expect(row.textContent, line.key).toContain(usd(line.amount));
    }
    expect(screen.getAllByTestId(/^line-/)).toHaveLength(answer.lines.length);
  });

  it('trial_balance: each account and both totals are the same', async () => {
    show(<TrialBalance restaurantId="r1" dateFrom={from} dateTo={to} />);
    const answer = await connector('trial_balance') as unknown as { accounts: { account_id: string | null; debit: number; credit: number }[]; total_debits: number; total_credits: number };
    for (const a of answer.accounts) {
      expect((await screen.findByTestId(`line-${a.account_id ?? 'retained_earnings_prior'}`)).textContent).toContain(usd(a.debit || a.credit));
    }
    expect(screen.getByTestId('line-total').textContent).toContain(usd(answer.total_debits));
    expect(screen.getByTestId('line-total').textContent).toContain(usd(answer.total_credits));
  });

  it('both call the same function with the same local dates', async () => {
    show(pages.income_statement);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    await connector('income_statement');
    expect(rpc.mock.calls[0]).toEqual(['get_financial_statements', { p_restaurant_id: 'r1', p_start: '2026-03-01', p_end: '2026-03-31' }]);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  });

  it('monthly_pnl holds the net income of the income statement', async () => {
    const report = await monthlyPnlReport({ rpc } as unknown as LedgerRpcClient, 'r1', '2026-03-01', '2026-03-31');
    expect(report).toMatchObject({ revenue: 990, cogs: 302, gross_profit: 688, labor: 402, prime_cost: 704, operating_income: -61, net_profit: -75 });
  });

  it('the connector reports a database error', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'no access' } });
    await expect(connector('income_statement')).rejects.toThrow(/no access/);
  });

  it('refuses an unknown statement type', async () => {
    await expect(connector('other')).rejects.toThrow(/Unknown statement type/);
  });
});

describe('ai-execute-tool has no calculation of its own', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/ai-execute-tool/index.ts'), 'utf8');
  const body = (name: string) => {
    const start = src.indexOf(`async function ${name}(`);
    return src.slice(start, src.indexOf('\nasync function ', start + 1));
  };
  it('does not read account_balances', () => expect(src).not.toMatch(/account_balances!inner/));
  it('get_financial_statement calls the shared function', () => expect(src).toMatch(/runFinancialStatementTool\(supabase, restaurant_id, args\)/));
  it('generate_report calls the shared functions', () => {
    const report = body('executeGenerateReport');
    expect(report).toMatch(/monthlyPnlReport\(/);
    expect(report).toMatch(/runFinancialStatementTool\(/);
    expect(report).not.toMatch(/get_bank_transaction_summary|get_inventory_valuation|fetchNetSales/);
  });
  it('get_expense_health calls the ledger function', () => {
    expect(body('executeGetExpenseHealth')).toMatch(/get_ledger_expense_health/);
    expect(body('executeGetExpenseHealth')).not.toMatch(/get_expense_health_metrics/);
  });
});
