import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { getTools } from '../../supabase/functions/_shared/tools-registry';

// ai-execute-tool/index.ts has Deno URL imports, so Vitest cannot import it.
// These source checks pin that it uses the tested pure formatters.
const src = readFileSync(
  resolve(__dirname, '../../supabase/functions/ai-execute-tool/index.ts'),
  'utf8',
);

describe('ai-execute-tool uses aiToolFormatters', () => {
  it.each([
    'POS_SALE_PREVIEW_COLUMNS',
    'mapTopSoldItems',
    'buildCashFlowSummary',
    'computeCashCoverage',
    'incomeStatementBasis',
    'monthlyPnlBasis',
    'summarizeDailySales',
    'orderChange',
  ])('imports and calls %s', (name) => {
    expect(src).toMatch(new RegExp(`import[^;]*\\b${name}\\b[^;]*from ['"]\\.\\./_shared/aiToolFormatters\\.ts['"]`));
    expect(src.split(name).length - 1).toBeGreaterThanOrEqual(2);
  });

  it('has no _7d cash-flow keys (D4)', () => {
    expect(src).not.toMatch(/_7d\b/);
  });

  it('reports orders, not line items, as the order count', () => {
    expect(src).not.toMatch(/transaction_count:\s*currentCount/);
    expect(src).not.toMatch(/average_transaction/);
    expect(src).not.toMatch(/\bsales_count:/);
    expect(src).toMatch(/order_count:/);
    expect(src).toMatch(/items_sold_count:/);
    expect(src).toMatch(/average_order_value:/);
  });

  it('keeps the revenue comparison when the previous order fetch fails', () => {
    expect(src).toMatch(/Promise\.allSettled\(\[\s*fetchNetSales\(/);
    expect(src).toMatch(/prevDaily\.status === 'fulfilled'/);
    expect(src).toMatch(/previous_order_count: null, order_change_percent: null/);
  });

  it('types the fetchDailySalesSummary client, not any', () => {
    expect(src).toMatch(/async function fetchDailySalesSummary\(\s*supabase: Parameters<typeof fetchNetSales>\[0\]/);
  });

});

describe('sales tool descriptions say orders and items sold', () => {
  it.each(['get_sales_summary', 'get_daily_sales_totals', 'get_kpis'])('%s mentions orders', (name) => {
    const def = getTools('rest-1', 'owner').find((t) => t.name === name);
    expect(def?.description).toMatch(/\borders?\b/i);
    expect(def?.description).toMatch(/\bitems sold\b/i);
  });
});

describe('P&L tool descriptions point the model at basis (D6)', () => {
  it.each(['get_financial_statement', 'generate_report'])('%s mentions basis', (name) => {
    const def = getTools('rest-1', 'owner').find((t) => t.name === name);
    expect(def?.description).toMatch(/\bbasis\b/);
  });
});
