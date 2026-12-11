import { describe, it, expect } from 'vitest';
import xml from '../fixtures/focus-datafeed-sample.xml?raw';
import { parseFocusDatafeed } from '../../supabase/functions/_shared/focusDatafeedParser.ts';

// ── helpers ──────────────────────────────────────────────────────────────────

/**
 * Build a document with a large dummy config/menu section that wraps the
 * <Checks> block — simulating the real 4.5 MB datafeed layout where ~90 % of
 * the bytes are non-check data that should be skipped by the parser.
 */
function wrapWithLargeConfig(checksXml: string, size = 50_000): string {
  const padding = 'X'.repeat(size);
  return (
    `<DailyData>` +
    `<Configuration>${padding}</Configuration>` +
    `<MenuItems>${padding}</MenuItems>` +
    `<Checks>${checksXml}</Checks>` +
    `<Employees>${padding}</Employees>` +
    `</DailyData>`
  );
}

describe('parseFocusDatafeed', () => {
  it('parses both checks from the datafeed', () => {
    const feed = parseFocusDatafeed(xml);
    expect(feed.checks).toHaveLength(2);
    expect(feed.checks.map((c) => c.checkId).sort()).toEqual(['1', '2']);
  });

  it('extracts the check header (id, total, order type, open time)', () => {
    const c = parseFocusDatafeed(xml).checks.find((c) => c.checkId === '1')!;
    expect(c.total).toBe(48.43);
    expect(c.orderTypeId).toBe('16');
    expect(c.openedAt).toContain('06/27/2026');
  });

  it('sums SeatRecord.TaxTotal1..5 across all seats into taxAmount', () => {
    const checks = parseFocusDatafeed(xml).checks;
    const c1 = checks.find((c) => c.checkId === '1')!;
    const c2 = checks.find((c) => c.checkId === '2')!;
    // check 1: TaxTotal1 3.30 + TaxTotal2 0.16
    expect(c1.taxAmount).toBe(3.46);
    // check 2: TaxTotal1 0.33
    expect(c2.taxAmount).toBe(0.33);
  });

  it('sums TaxTotal1..5 across multiple seats on the same check', () => {
    const x =
      '<DailyData><Checks><Check><CheckRecord><ID>10</ID><Total>10.00</Total></CheckRecord>' +
      '<Seats>' +
      '<Seat><SeatRecord><TaxTotal1>1.00</TaxTotal1><TaxTotal2>0.50</TaxTotal2></SeatRecord></Seat>' +
      '<Seat><SeatRecord><TaxTotal1>2.25</TaxTotal1></SeatRecord></Seat>' +
      '</Seats></Check></Checks></DailyData>';
    const c = parseFocusDatafeed(x).checks[0];
    expect(c.taxAmount).toBe(3.75);
  });

  it('defaults taxAmount to 0 when SeatRecord/TaxTotal fields are absent', () => {
    const x =
      '<DailyData><Checks><Check><CheckRecord><ID>11</ID><Total>5.00</Total></CheckRecord>' +
      '<Seats><Seat><CheckItemRecord><Key>1</Key></CheckItemRecord></Seat></Seats></Check></Checks></DailyData>';
    const c = parseFocusDatafeed(x).checks[0];
    expect(c.taxAmount).toBe(0);
  });

  it('sums negative TaxTotal values for refund checks', () => {
    const x =
      '<DailyData><Checks><Check><CheckRecord><ID>12</ID><Total>-5.00</Total></CheckRecord>' +
      '<Seats><Seat><SeatRecord><TaxTotal1>-0.33</TaxTotal1></SeatRecord></Seat></Seats></Check></Checks></DailyData>';
    const c = parseFocusDatafeed(x).checks[0];
    expect(c.taxAmount).toBe(-0.33);
  });

  it('extracts priced line items and their category', () => {
    const c = parseFocusDatafeed(xml).checks.find((c) => c.checkId === '1')!;
    const priced = c.items.filter((i) => i.price != null);
    expect(priced.length).toBe(3);
    const cake = priced.find((i) => i.name === 'Lg Rnd Custom');
    expect(cake).toBeTruthy();
    expect(cake!.price).toBe(39.99);
    expect(cake!.reportGroupId).toBe('22');
    expect(cake!.recordNumber).toBe('214');
  });

  it('reads the POS login (OwnerID, OwnerName) on each line item', () => {
    const c = parseFocusDatafeed(xml).checks.find((c) => c.checkId === '1')!;
    const cake = c.items.find((i) => i.name === 'Lg Rnd Custom')!;
    expect(cake.ownerId).toBe('16');
    expect(cake.ownerName).toBe('MASKED');
  });

  it('gives null ownerId and ownerName when the line has no OwnerID', () => {
    const x =
      '<DailyData><Checks><Check><CheckRecord><ID>13</ID><Total>5.00</Total></CheckRecord>' +
      '<Seats><Seat><CheckItemRecord><Key>1</Key><GuestCheckName>Cone</GuestCheckName>' +
      '<Price>5.00</Price></CheckItemRecord></Seat></Seats></Check></Checks></DailyData>';
    const item = parseFocusDatafeed(x).checks[0].items[0];
    expect(item.ownerId).toBeNull();
    expect(item.ownerName).toBeNull();
  });

  it.each([
    ['empty', '<OwnerID></OwnerID><OwnerName></OwnerName>', null, null],
    ['whitespace-only', '<OwnerID>   </OwnerID><OwnerName>  </OwnerName>', null, null],
    ['zero', '<OwnerID>0</OwnerID><OwnerName>ZERO</OwnerName>', '0', 'ZERO'],
    ['negative', '<OwnerID>-1</OwnerID><OwnerName>NEG</OwnerName>', '-1', 'NEG'],
  ])('reads %s owner fields as null or as the exact text', (_label, owner, id, name) => {
    const x =
      '<DailyData><Checks><Check><CheckRecord><ID>13</ID><Total>5.00</Total></CheckRecord>' +
      '<Seats><Seat><CheckItemRecord><Key>1</Key><GuestCheckName>Cone</GuestCheckName>' +
      `<Price>5.00</Price>${owner}</CheckItemRecord></Seat></Seats></Check></Checks></DailyData>`;
    const item = parseFocusDatafeed(x).checks[0].items[0];
    expect(item.ownerId).toBe(id);
    expect(item.ownerName).toBe(name);
  });

  it('flags kitchen-comment lines so the sync can skip them (PII)', () => {
    const c = parseFocusDatafeed(xml).checks.find((c) => c.checkId === '1')!;
    expect(c.items.some((i) => i.isKitchenComment)).toBe(true);
    // kitchen comments are never priced sale items
    expect(c.items.filter((i) => i.isKitchenComment).every((i) => i.price == null)).toBe(true);
  });

  it('extracts payments with amount and masked card last-4', () => {
    const c = parseFocusDatafeed(xml).checks.find((c) => c.checkId === '1')!;
    expect(c.payments).toHaveLength(1);
    expect(c.payments[0]).toMatchObject({ name: 'Online Ordering', amount: 48.43 });
    expect(c.payments[0].cardLast4).toBe('0000');
  });

  it('parses a second check incl. a gift-card payment', () => {
    const c = parseFocusDatafeed(xml).checks.find((c) => c.checkId === '2')!;
    expect(c.total).toBe(4.31);
    expect(c.payments[0]).toMatchObject({ name: 'Redeem Gift Crd', amount: 4.31 });
    expect(c.items.filter((i) => i.price != null).some((i) => i.price === 6.99)).toBe(true);
  });

  it('returns numeric amounts (not strings)', () => {
    const c = parseFocusDatafeed(xml).checks[0];
    expect(typeof c.total).toBe('number');
    expect(typeof c.payments[0].amount).toBe('number');
  });

  it('extracts deleted check ids from DeleteRecord', () => {
    const x =
      '<DailyData><Checks><DeleteRecord><ID>7</ID></DeleteRecord>' +
      '<Check><CheckRecord><ID>3</ID><Total>1.00</Total></CheckRecord></Check></Checks></DailyData>';
    const f = parseFocusDatafeed(x);
    expect(f.deletedCheckIds).toContain('7');
    expect(f.checks).toHaveLength(1);
    expect(f.checks[0].checkId).toBe('3');
  });

  it('handles an empty datafeed without throwing', () => {
    expect(parseFocusDatafeed('<DailyData><Checks></Checks></DailyData>').checks).toEqual([]);
    expect(parseFocusDatafeed('<DailyData></DailyData>').checks).toEqual([]);
  });

  // ── CPU fix: pre-extraction of <Checks> block ──────────────────────────────

  it('parses identically when a large config section surrounds the <Checks> block (CPU-fix pre-extraction)', () => {
    // Extract just the <Checks>...</Checks> content from the fixture to build the wrapped doc.
    const checksStart = xml.indexOf('<Checks>');
    const checksEnd = xml.indexOf('</Checks>') + '</Checks>'.length;
    const checksBlockContent = xml.slice(checksStart + '<Checks>'.length, checksEnd - '</Checks>'.length);

    const wrapped = wrapWithLargeConfig(checksBlockContent);

    const fromFixture = parseFocusDatafeed(xml);
    const fromWrapped = parseFocusDatafeed(wrapped);

    // Both documents must produce identical check counts, ids, and totals.
    expect(fromWrapped.checks).toHaveLength(fromFixture.checks.length);
    expect(fromWrapped.checks.map((c) => c.checkId).sort()).toEqual(
      fromFixture.checks.map((c) => c.checkId).sort(),
    );
    for (const check of fromFixture.checks) {
      const wrapped = fromWrapped.checks.find((c) => c.checkId === check.checkId)!;
      expect(wrapped).toBeTruthy();
      expect(wrapped.total).toBe(check.total);
      expect(wrapped.items.length).toBe(check.items.length);
      expect(wrapped.payments.length).toBe(check.payments.length);
    }
    expect(fromWrapped.deletedCheckIds).toEqual(fromFixture.deletedCheckIds);
  });

  it('returns empty result without throwing for a config-only feed with no <Checks> block (CPU-fix early-exit)', () => {
    // A datafeed that contains only configuration/menu data and no <Checks> section.
    const configOnlyXml =
      '<DailyData><Configuration><Item><ID>1</ID><Name>Espresso</Name></Item></Configuration>' +
      '<MenuItems><Item><ID>2</ID></Item></MenuItems></DailyData>';

    const result = parseFocusDatafeed(configOnlyXml);
    expect(result.checks).toEqual([]);
    expect(result.deletedCheckIds).toEqual([]);
  });
});
