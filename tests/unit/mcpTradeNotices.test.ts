import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  NOTICE_DEADLINE_MS,
  NOTICE_LIMIT,
  sendWithdrawnNotices,
} from '../../supabase/functions/_shared/mcpTradeNotices';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const RID = 'r-1';
const trade = (id: string, over: Row = {}): Row => ({
  id, restaurant_id: RID, status: 'cancelled', cancel_reason: 'shift_reassigned', ...over,
});

describe('sendWithdrawnNotices (shift trade gaps D4)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends withdrawn only for the trades that the reassign cancelled', async () => {
    const { supabase, recorded } = makeFakeSupabase({
      tables: {
        shift_trades: [
          trade('t-1'),
          trade('t-2', { status: 'open', cancel_reason: null }),
          trade('t-3', { cancel_reason: 'manager' }),
          trade('t-4', { restaurant_id: 'r-2' }),
        ],
      },
    });
    const out = await sendWithdrawnNotices(supabase, RID, ['t-1', 't-2', 't-3', 't-4']);
    expect(out).toEqual([{ trade_id: 't-1', notification: 'sent' }]);
    expect(recorded.invokes).toEqual([{ name: 'send-shift-trade-notification', body: { tradeId: 't-1', action: 'withdrawn' } }]);
  });

  it('starts no notice after the deadline and says so', async () => {
    let clock = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const ids = Array.from({ length: NOTICE_LIMIT + 2 }, (_, i) => `t-${i}`);
    const { supabase, recorded } = makeFakeSupabase({
      tables: { shift_trades: ids.map((id) => trade(id)) },
      // Each notice uses the full deadline, so the 2 notices in the queue cannot start.
      invoke: async () => {
        await Promise.resolve();
        clock += NOTICE_DEADLINE_MS;
        return { data: { success: true }, error: null };
      },
    });
    const out = await sendWithdrawnNotices(supabase, RID, ids);
    expect(recorded.invokes).toHaveLength(NOTICE_LIMIT);
    const late = out.filter((n) => n.note);
    expect(late).toHaveLength(2);
    expect(late.every((n) => n.notification === 'failed')).toBe(true);
  });

  it('gives failed with a note and sends nothing when the read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { supabase, recorded } = makeFakeSupabase({
      tables: { shift_trades: [trade('t-1')] },
      readErrors: { shift_trades: { message: 'boom' } },
    });
    const out = await sendWithdrawnNotices(supabase, RID, ['t-1']);
    expect(out).toEqual([expect.objectContaining({ trade_id: 't-1', notification: 'failed' })]);
    expect(out[0].note).toMatch(/list_shift_trades/);
    expect(recorded.invokes).toHaveLength(0);
  });

  it('counts a stalled read against the deadline and gives failed with a note', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const invoke = vi.fn();
      // The read never answers.
      const stalled = new Promise(() => undefined);
      const supabase = {
        from: () => ({ select: () => ({ eq: () => ({ in: () => stalled }) }) }),
        functions: { invoke },
      } as unknown as Parameters<typeof sendWithdrawnNotices>[0];

      const pending = sendWithdrawnNotices(supabase, RID, ['t-1']);
      await vi.advanceTimersByTimeAsync(NOTICE_DEADLINE_MS);
      const out = await pending;

      expect(out).toEqual([expect.objectContaining({ trade_id: 't-1', notification: 'failed' })]);
      expect(out[0].note).toMatch(/list_shift_trades/);
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing for no trade ids', async () => {
    const { supabase, recorded } = makeFakeSupabase();
    expect(await sendWithdrawnNotices(supabase, RID, [])).toEqual([]);
    expect(recorded.reads).toHaveLength(0);
  });
});
