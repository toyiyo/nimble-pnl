import { describe, expect, it, vi } from 'vitest';

import { parseFocusDatafeed } from '../../supabase/functions/_shared/focusDatafeedParser';
import {
  processDayTransactions,
  type TransactionSupabaseDeps,
} from '../../supabase/functions/_shared/focusTransactionSyncHandler';

/** An invented check that stays open. The daily files of three days hold it. */
const OPEN_CHECK_FEED = `<DailyData><Checks><Check>
<CheckRecord><ID>7</ID><TimeOpened>03/02/2026 11:00:00</TimeOpened><StationOpenedID>3</StationOpenedID>
<Guests>1</Guests><Total>21.60</Total></CheckRecord>
<Seats><Seat><SeatRecord><Key>1</Key><TaxTotal1>1.60</TaxTotal1></SeatRecord>
<CheckItemRecord><Key>4</Key><GuestCheckName>Test Pretzel</GuestCheckName><Price>20.00</Price></CheckItemRecord>
<CheckItemRecord><Key>5</Key><GuestCheckName>A NOTE</GuestCheckName><FlagsKitchenComment>Y</FlagsKitchenComment></CheckItemRecord>
<PaymentRecord><Key>9</Key><Name>Visa</Name><Amount>5.00</Amount></PaymentRecord>
</Seat></Seats></Check></Checks></DailyData>`;

function makeSupabase() {
  const writes: { table: string; data: unknown; options: unknown }[] = [];
  const supabase = {
    from: (table: string) => ({
      upsert: (data: unknown, options: unknown) => {
        writes.push({ table, data, options });
        return { select: async () => ({ data: [], error: null }) };
      },
      update: vi.fn(),
    }),
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  } as unknown as TransactionSupabaseDeps;
  return { supabase, writes };
}

const config = { restaurantId: 'r1', storeId: 's1', apiKey: 'k', apiSecret: 's', baseUrl: 'https://example.com' };

describe('Focus checks that repeat in daily files', () => {
  it('reads the station that opened the check and the missing close time', () => {
    const [check] = parseFocusDatafeed(OPEN_CHECK_FEED).checks;
    expect(check).toMatchObject({ checkId: '7', openedAt: '03/02/2026 11:00:00', closedAt: null, stationOpenedId: '3' });
  });

  it('stores the list of the lines of each file, so that the rollup can delete old lines', async () => {
    const { supabase, writes } = makeSupabase();
    const before = Date.now();
    const result = await processDayTransactions(
      { supabase, fetchDatafeed: vi.fn().mockResolvedValue({ ok: true, xml: OPEN_CHECK_FEED }) },
      config, '2026-03-03',
    );
    expect(result.status).toBe('ok');

    const order = writes.find((write) => write.table === 'focus_orders');
    expect(order?.data).toMatchObject({ business_date: '2026-03-03', closed_at_local: null, station_opened_id: '3' });

    const feed = writes.find((write) => write.table === 'focus_day_feeds');
    expect(feed?.options).toEqual({ onConflict: 'restaurant_id,business_date' });
    expect(feed?.data).toMatchObject({
      restaurant_id: 'r1', business_date: '2026-03-03', checks: { '7': { items: ['4'], payments: ['9'] } },
    });
    // The time is from before the fetch. A row of a newer import is then never old.
    expect(Date.parse((feed?.data as { fetched_at: string }).fetched_at)).toBeGreaterThanOrEqual(before);
    expect(writes.at(-1)?.table).toBe('focus_day_feeds');
  });
});
