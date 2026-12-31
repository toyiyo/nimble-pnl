import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// The text rule for an automatic transfer is in SQL only. This test runs the
// two patterns of the migration on the list of the pgTAP test, and on more
// texts of payment companies. All texts are invented.

const read = (file: string) => readFileSync(path.resolve(__dirname, '../../supabase', file), 'utf8');

const rule = /FUNCTION public\.bank_text_names_transfer[\s\S]*?\$\$;/.exec(read('migrations/20261231020000_auto_bank_transfers.sql'))![0];
const pattern = (operator: string) => new RegExp(new RegExp(`lower\\(p_text\\) ${operator} '([^']+)'`).exec(rule)![1]);
const transferWords = pattern('~');
const stopWords = pattern('!~');
const namesTransfer = (text: string) => transferWords.test(text.toLowerCase()) && !stopWords.test(text.toLowerCase());

const samples = [...read('tests/94_auto_transfer_rules.test.sql').matchAll(/^ {2}\('([^']*)', (true|false)\)/gm)]
  .map(([, text, names]) => [text, names === 'true'] as const);

describe('bank_text_names_transfer', () => {
  it('reads the list of the pgTAP test', () => {
    expect(samples.length).toBeGreaterThanOrEqual(19);
  });

  it.each(samples)('"%s" gives %s, as in SQL', (text, names) => {
    expect(namesTransfer(text)).toBe(names);
  });

  it.each([
    'STRIPE TRANSFER ST-000', 'SQUARE INC TRANSFER', 'PAYPAL INST XFER', 'VENMO TRANSFER', 'CASHAPP TRANSFER', 'TOAST TRANSFER',
    'CLOVER TRANSFER', 'SHOPIFY TRANSFER', 'DOORDASH TRANSFER', 'UBER TRANSFER', 'GRUBHUB TRANSFER', 'WISE TRANSFER',
  ])('"%s" is a payment of a different company', (text) => {
    expect(transferWords.test(text.toLowerCase())).toBe(true);
    expect(namesTransfer(text)).toBe(false);
  });

  it.each(['Transferee LLC', 'Coffee transfer', 'Feed store transfer', 'Squarely transfer'])('uses whole words: "%s"', (text) => {
    expect(namesTransfer(text)).toBe(!text.startsWith('Transferee'));
  });
});
