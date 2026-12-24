import { readFileSync } from 'node:fs';

import { describe, it, expect } from 'vitest';

import { ruleConditions } from '../../supabase/functions/_shared/accounting/ruleConditions';

describe('ruleConditions', () => {
  const bank = { description_pattern: 'soda', description_match_type: 'contains' };
  const pos = { item_name_pattern: 'soda', item_name_match_type: 'contains' };
  it('reads the description of a bank line', () => {
    expect(ruleConditions('bank', 'contains', 'soda')).toEqual({ applies_to: 'bank_transactions', ...bank });
  });
  // With no item pattern, the matcher takes each sale.
  it('reads the item name of a sale', () => {
    expect(ruleConditions('pos', 'contains', 'soda')).toEqual({ applies_to: 'pos_sales', ...pos });
  });
  it('reads the two fields for a rule for both', () => {
    expect(ruleConditions('both', 'contains', 'soda')).toEqual({ applies_to: 'both', ...bank, ...pos });
  });
});

it('the import of a bank file runs only the rules that are on', () => {
  const source = readFileSync('src/hooks/useBankStatementImport.tsx', 'utf8');
  const call = source.slice(source.indexOf("rpc('apply_rules_to_bank_transactions'"));
  expect(call.slice(0, call.indexOf('});'))).toContain('p_only_auto: true');
});
