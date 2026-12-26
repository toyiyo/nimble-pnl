import { readFileSync } from 'node:fs';

import { describe, it, expect } from 'vitest';
import { ledgerSourceOf } from '../../supabase/functions/_shared/accounting/ledgerSource';

const bearer = (claims: unknown) => `Bearer h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

describe('ledgerSourceOf', () => {
  it('gives connector for a token of an OAuth client', () => {
    expect(ledgerSourceOf(bearer({ sub: 'u', client_id: 'claude-client' }))).toBe('connector');
  });
  it.each([
    ['a token of the app', bearer({ sub: 'u', name: 'José' })],
    ['an empty client', bearer({ sub: 'u', client_id: '' })],
    ['a client that is not text', bearer({ sub: 'u', client_id: true })],
    ['a token that is not correct', 'Bearer x'],
    ['no token', ''],
  ])('gives ai, the stricter source, for %s', (_name, header) => {
    expect(ledgerSourceOf(header)).toBe('ai');
  });
});

it('no edge function reads or sends the source as a header', () => {
  for (const name of ['ai-execute-tool', 'mcp']) {
    expect(readFileSync(`supabase/functions/${name}/index.ts`, 'utf8')).not.toContain('x-ledger-source');
  }
});
