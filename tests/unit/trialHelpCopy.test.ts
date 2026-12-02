import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const files = [
  'src/content/help/getting-started/subscription-plans.md',
  'src/content/help/getting-started/sign-in-create-account.md',
];

describe('trial help copy', () => {
  it.each(files)('%s has no 14-day trial text', (f) => {
    const text = read(f);
    expect(text).not.toMatch(/14-day/i);
    expect(text).not.toMatch(/14 days/i);
  });

  it.each(files)('%s mentions 30', (f) => {
    expect(read(f)).toContain('30');
  });

  it('helpdesk README copies the sign-in summary', () => {
    const article = read(files[1]);
    const match = article.match(/^summary:\s*"(.*)"\s*$/m);
    expect(match).not.toBeNull();
    expect(read('docs/helpdesk/README.md')).toContain(match![1]);
  });

  it('INTEGRATIONS.md has no 14-day Growth trial text', () => {
    expect(read('docs/INTEGRATIONS.md')).not.toMatch(/14-day Growth trial/);
  });
});
