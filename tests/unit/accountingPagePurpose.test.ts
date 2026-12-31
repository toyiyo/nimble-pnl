import { describe, expect, it } from 'vitest';

import { ACCOUNTING_GROUP_LABELS, navigationGroups } from '@/components/AppSidebar.nav.data';
import { EXTRA_VIEWS, PAGE_TEXTS, pageText } from '@/lib/accounting/pagePurpose';
import { getArticleBySlug, helpArticles } from '@/lib/helpContent';

const accountingPaths = navigationGroups
  .filter((group) => ACCOUNTING_GROUP_LABELS.includes(group.label))
  .flatMap((group) => group.items.map((item) => item.path));

describe('the texts of the accounting pages', () => {
  it('has a text for each accounting page of the menu, and no other text', () => {
    expect(Object.keys(PAGE_TEXTS).sort()).toEqual([...accountingPaths].sort());
  });

  it.each(accountingPaths)('%s: a purpose, an example and a help article that exists', (path) => {
    const text = pageText(path)!;
    expect(text.purpose.length).toBeGreaterThan(20);
    expect(text.example.length).toBeGreaterThan(20);
    expect(getArticleBySlug(text.article), text.article).toBeDefined();
  });

  /** An accounting word in a purpose, an example or a summary needs a meaning on the same page. */
  it.each(accountingPaths)('%s: explains each accounting word that it uses', (path) => {
    const { purpose, example, summary, words = [] } = pageText(path)!;
    const explained = words.map(({ word }) => word.toLowerCase()).join(' ');
    const JARGON = ['principal', 'depreciation', 'amortization', 'accrual', 'ledger', 'liability', 'equity', 'debit',
      'clearing', 'liquidity', 'run rate', 'break-even', 'trial balance'];
    for (const word of JARGON) {
      if (`${purpose} ${example} ${summary}`.toLowerCase().includes(word)) expect(explained, `${path}: ${word}`).toContain(word);
    }
  });

  it('links each extra view to a page of the menu', () => {
    for (const view of EXTRA_VIEWS) {
      expect(accountingPaths).toContain(view.page);
      expect(view.path.startsWith(`${view.page}?`)).toBe(true);
    }
  });

  it('has no broken link in the related articles of the accounting help', () => {
    for (const article of helpArticles.filter(({ category }) => category === 'financials-and-accounting')) {
      for (const slug of article.related) expect(getArticleBySlug(slug), `${article.slug} -> ${slug}`).toBeDefined();
      for (const [, slug] of article.body.matchAll(/\]\(\/help\/([a-z0-9-]+)\)/g)) {
        if (slug !== 'payroll-calculations') expect(getArticleBySlug(slug), `${article.slug} -> ${slug}`).toBeDefined();
      }
    }
  });
});
