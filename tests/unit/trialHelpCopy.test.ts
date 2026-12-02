import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const SIGN_IN_ARTICLE = 'src/content/help/getting-started/sign-in-create-account.md';
const files = [
  'src/content/help/getting-started/subscription-plans.md',
  SIGN_IN_ARTICLE,
];

describe('trial help copy', () => {
  it.each(files)('%s has no 14-day trial text', (f) => {
    const text = read(f);
    expect(text).not.toMatch(/14-day/i);
    expect(text).not.toMatch(/14 days/i);
  });

  it.each(files)('%s mentions a 30-day trial', (f) => {
    expect(read(f)).toMatch(/30[- ]day|30 days/i);
  });

  it('helpdesk README copies the sign-in summary', () => {
    const article = read(SIGN_IN_ARTICLE);
    const summary = article.match(/^summary:\s*"(.*)"\s*$/m)?.[1];
    expect(summary).toBeTruthy();
    expect(read('docs/helpdesk/README.md')).toContain(summary as string);
  });

  it('INTEGRATIONS.md has no 14-day Growth trial text', () => {
    expect(read('docs/INTEGRATIONS.md')).not.toMatch(/14-day Growth trial/);
  });
});
