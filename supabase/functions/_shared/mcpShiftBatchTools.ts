/**
 * The MCP shift batch and trade tools: swap_shifts, batch_update_shifts,
 * list_shift_trades, approve_shift_trade, decline_shift_trade, and
 * cancel_shift_trade.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D10, D11,
 * and docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md D4, D9.
 *
 * The preview applies all the changes to one shift set, then checks each
 * changed shift. So two shifts that swap at the same time do not show a
 * false overlap with each other. The conflict rules are the rules of the
 * shift tools (mcpScheduleWriteTools.ts).
 *
 * swap_shifts and batch_update_shifts write through one RPC each, in one
 * transaction. A change to a published shift stays pending: publish_week
 * sends it. The trade tools call the RPCs of the web UI and then the trade
 * notifier, as useShiftTrades.ts does.
 */

import {
  diffConflicts,
  showTime,
  type MarkedConflict,
  type ShiftConflict,
} from './mcpScheduleWritePreview.ts';
import {
  loadEmployees,
  loadLabor,
  loadOpenTrades,
  loadTargets,
  loadWindowShifts,
  previewSide,
  resolveAfter,
  rpcConflicts,
  shiftSetConflicts,
  ShiftWriteError,
  sideOf,
  tradeDetail,
  weeksOf,
  type ShiftForWrite,
  type ShiftSide,
} from './mcpScheduleWriteTools.ts';
import {
  assertFresh,
  type Client,
  rowStamp,
  fail,
  failFromRpc,
  isPlainObject,
  MAX_TEXT,
  must,
  requireId,
  runHandler,
  type PreviewFingerprint,
  runWriteFlow,
  stampOf,
  ToolFail,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';
import { notifyTrade, sendWithdrawnNotices } from './mcpTradeNotices.ts';
import { MAX_BATCH_CHANGES, TRADE_LIST_DEFAULT, TRADE_LIST_MAX, TRADE_STATUSES } from './mcpWebToolLimits.ts';

/** The most changes of one batch_update_shifts call (design D10). */
export { MAX_BATCH_CHANGES };
const CHANGE_KEYS = ['employee_id', 'start', 'end', 'break', 'position', 'notes'];
const TRADE_COLUMNS =
  'id, status, offered_shift_id, offered_by_employee_id, accepted_by_employee_id, target_employee_id, reason, ' +
  'manager_note, cancel_reason, created_at, updated_at';
/** D9: the newest pickup refusals that list_shift_trades shows for each trade. */
const REFUSALS_PER_TRADE = 3;
const PENDING_NOTE =
  'A change to a published shift is in the change log. Nobody gets a notification now. publish_week sends them.';

type Row = Record<string, unknown>;

interface PlannedChange {
  original: ShiftForWrite;
  after: ShiftSide;
  /**
   * True when the change gives the shift a different employee. The employee
   * must then be active. mcp_batch_update_shifts applies the same rule.
   */
  setsEmployee: boolean;
}

// ---------------------------------------------------------------------------
// The shared preview
// ---------------------------------------------------------------------------

/**
 * The conflicts and the labor of a set of changes that apply at one time.
 * Each conflict is marked new when the shift did not have it before.
 */
async function planPreview(
  ctx: WebToolContext,
  changes: PlannedChange[],
  /** The trade that the approve preview approves. It is not a conflict of its own approval. */
  ownTradeId?: string,
) {
  const { supabase, restaurantId, tz } = ctx;
  const ids = changes.map((c) => c.original.id);
  const befores = changes.map((c) => sideOf(c.original));
  const afters = changes.map((c) => c.after);
  const employeeIds = [...new Set([...befores, ...afters].map((s) => s.employee_id))];
  const employees = await loadEmployees(supabase, restaurantId, employeeIds);
  for (const c of changes) {
    if (c.setsEmployee && employees.get(c.after.employee_id)?.is_active !== true) {
      fail('EMPLOYEE_NOT_FOUND', `No active employee ${c.after.employee_id} in this restaurant.`);
    }
  }

  const [window, trades, rpcFor, labor] = await Promise.all([
    loadWindowShifts(supabase, restaurantId, employeeIds, [...befores, ...afters].flatMap((s) => [s.start_time, s.end_time])),
    loadOpenTrades(supabase, restaurantId, ids),
    rpcConflicts(supabase, restaurantId, [...befores, ...afters]),
    loadLabor(supabase, ctx, changes.map((c) => ({
      id: c.original.id,
      before: sideOf(c.original),
      after: c.after,
      cancelled: c.original.status === 'cancelled',
    }))),
  ]);

  const changed = new Set(ids);
  const others = window.filter((s) => !changed.has(s.id));
  const setBefore = [...others, ...changes.map((c) => ({ id: c.original.id, status: c.original.status, ...sideOf(c.original) }))];
  const setAfter = [...others, ...changes.map((c) => ({ id: c.original.id, status: c.original.status, ...c.after }))];

  const planned = changes.map((c) => {
    const id = c.original.id;
    const before = sideOf(c.original);
    const weeks = weeksOf([before, c.after], tz);
    const conflictsBefore: ShiftConflict[] = [
      ...shiftSetConflicts(setBefore, id, employees, weeks, tz),
      ...rpcFor(before, id),
    ];
    const conflictsAfter: ShiftConflict[] = [
      ...shiftSetConflicts(setAfter, id, employees, weeks, tz),
      ...rpcFor(c.after, id),
      ...trades
        .filter((t) => t.offered_shift_id === id && t.id !== ownTradeId)
        .map((t) => ({
          type: 'open_trade' as const,
          employee_id: before.employee_id,
          other_id: t.id,
          shift_id: id,
          detail: tradeDetail(t, c.after.employee_id !== before.employee_id ? 'move' : 'keep'),
        })),
    ];
    const conflicts: MarkedConflict[] = diffConflicts(conflictsBefore, conflictsAfter);
    return {
      shift_id: id,
      published: c.original.is_published,
      before: previewSide(before, tz, employees),
      after: previewSide(c.after, tz, employees),
      conflicts,
    };
  });
  return { changes: planned, labor, employees };
}

/** The shift tool helpers throw `ShiftWriteError`. The web tools give the same code. */
async function adoptShiftErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ShiftWriteError) throw new ToolFail(err.code, err.message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// swap_shifts
// ---------------------------------------------------------------------------

async function swapShifts(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const a = requireId(args, 'shift_id_a');
  const b = requireId(args, 'shift_id_b');
  if (a === b) fail('INVALID_ARGUMENTS', 'Give two different shifts.');

  const plan = async () => {
    const targets = await loadTargets(ctx.supabase, ctx.restaurantId, [a, b]);
    const shiftA = targets.get(a)!;
    const shiftB = targets.get(b)!;
    if (shiftA.employee_id === shiftB.employee_id) fail('INVALID_ARGUMENTS', 'The two shifts have the same employee.');
    if (shiftA.status === 'cancelled' || shiftB.status === 'cancelled') {
      fail('INVALID_ARGUMENTS', 'A cancelled shift cannot be swapped.');
    }
    return [
      { original: shiftA, after: { ...sideOf(shiftA), employee_id: shiftB.employee_id }, setsEmployee: true },
      { original: shiftB, after: { ...sideOf(shiftB), employee_id: shiftA.employee_id }, setsEmployee: true },
    ];
  };

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'swap_shifts',
    normalizedArgs: { shift_id_a: a, shift_id_b: b },
    tokenIds: [a, b],
    preview: async () => {
      const changes = await plan();
      const out = await planPreview(ctx, changes);
      return {
        rows: changes.map((c) => ({ id: c.original.id, updated_at: c.original.updated_at })),
        data: {
          tz: ctx.tz,
          changes: out.changes,
          labor: out.labor,
          notifications: { status: 'pending', note: PENDING_NOTE },
        },
      };
    },
    confirm: async (rows) => {
      const res = await ctx.supabase.rpc('mcp_swap_shifts', {
        p_restaurant_id: ctx.restaurantId,
        p_shift_a: a,
        p_expected_a: stampOf(rows, a),
        p_shift_b: b,
        p_expected_b: stampOf(rows, b),
      });
      if (res.error) failFromRpc(res.error, 'mcp_swap_shifts');
      return {
        tz: ctx.tz,
        shifts: (res.data as Row | null)?.shifts ?? [],
        notifications: { status: 'pending', note: PENDING_NOTE },
      };
    },
  });
}

// ---------------------------------------------------------------------------
// batch_update_shifts
// ---------------------------------------------------------------------------

interface BatchItem {
  shiftId: string;
  change: Row;
}

function readBatch(args: Row): BatchItem[] {
  const list = args.changes;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BATCH_CHANGES) {
    fail('INVALID_ARGUMENTS', `changes must hold 1 to ${MAX_BATCH_CHANGES} changes.`);
  }
  const seen = new Set<string>();
  return list.map((item, i) => {
    if (!isPlainObject(item)) fail('INVALID_ARGUMENTS', `change ${i + 1} must be an object.`);
    const shiftId = requireId(item, 'shift_id');
    if (seen.has(shiftId)) fail('INVALID_ARGUMENTS', `change ${i + 1}: shift ${shiftId} occurs more than one time.`);
    seen.add(shiftId);
    const change: Row = {};
    for (const key of CHANGE_KEYS) if (item[key] !== undefined) change[key] = item[key];
    // The same form as shift_id: a valid UUID in lower case, so the preview,
    // the employee check, and the write use one id.
    if (change.employee_id !== undefined) change.employee_id = requireId(item, 'employee_id');
    if (Object.keys(change).length === 0) fail('INVALID_ARGUMENTS', `change ${i + 1}: give at least one field to change.`);
    return { shiftId, change };
  });
}

async function planBatch(
  ctx: WebToolContext,
  items: BatchItem[],
  /** On a confirm: the token rows. A changed row gives STALE_PREVIEW before the changes are checked again. */
  previewRows?: PreviewFingerprint[],
): Promise<PlannedChange[]> {
  const targets = await loadTargets(ctx.supabase, ctx.restaurantId, items.map((i) => i.shiftId));
  if (previewRows) assertFresh(previewRows, new Map([...targets].map(([id, t]) => [id, t.updated_at])));
  return items.map((item, i) => {
    const original = targets.get(item.shiftId)!;
    try {
      const after = resolveAfter(sideOf(original), item.change, ctx.tz);
      return { original, after, setsEmployee: after.employee_id !== original.employee_id };
    } catch (err) {
      if (err instanceof ShiftWriteError) fail(err.code, `change ${i + 1}: ${err.message}`);
      throw err;
    }
  });
}

async function batchUpdateShifts(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const items = readBatch(args);
  const ids = items.map((i) => i.shiftId);
  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'batch_update_shifts',
    normalizedArgs: items.map((i) => ({ shift_id: i.shiftId, ...i.change })),
    tokenIds: ids,
    preview: async () => {
      const changes = await planBatch(ctx, items);
      const out = await planPreview(ctx, changes);
      const anyPublished = changes.some((c) => c.original.is_published);
      return {
        rows: changes.map((c) => ({ id: c.original.id, updated_at: c.original.updated_at })),
        data: {
          tz: ctx.tz,
          count: changes.length,
          changes: out.changes,
          labor: out.labor,
          notifications: anyPublished
            ? { status: 'pending', note: PENDING_NOTE }
            : { status: 'not_needed', note: 'All the shifts are drafts. Nobody gets a notification.' },
        },
      };
    },
    confirm: async (rows) => {
      // The values come from the current rows. A row that changed after the
      // preview gives STALE_PREVIEW here, and the RPC gives PT409 for a change
      // after this read.
      const changes = await planBatch(ctx, items, rows);
      // D4: the trades that a change of employee cancels. Read before the write.
      const moved = changes.filter((c) => c.setsEmployee).map((c) => c.original.id);
      const tradeIds = (await loadOpenTrades(ctx.supabase, ctx.restaurantId, moved)).map((t) => t.id);
      const payload = changes.map((c) => ({
        id: c.original.id,
        expected_updated_at: stampOf(rows, c.original.id),
        employee_id: c.after.employee_id,
        start_time: c.after.start_time,
        end_time: c.after.end_time,
        break_duration: c.after.break_duration ?? 0,
        position: c.after.position,
        notes: c.after.notes,
      }));
      const res = await ctx.supabase.rpc('mcp_batch_update_shifts', {
        p_restaurant_id: ctx.restaurantId,
        p_changes: payload,
      });
      if (res.error) failFromRpc(res.error, 'mcp_batch_update_shifts');
      const tradeNotices = await sendWithdrawnNotices(ctx.supabase, ctx.restaurantId, tradeIds);
      return {
        tz: ctx.tz,
        updated: payload.length,
        shifts: (res.data as Row | null)?.shifts ?? [],
        notifications: changes.some((c) => c.original.is_published)
          ? { status: 'pending', note: PENDING_NOTE }
          : { status: 'not_needed' },
        ...(tradeNotices.length > 0 ? { trade_notices: tradeNotices } : {}),
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Trades
// ---------------------------------------------------------------------------

async function loadTrade(ctx: WebToolContext, tradeId: string): Promise<Row> {
  const row = must<Row | null>(
    await ctx.supabase
      .from('shift_trades')
      .select(TRADE_COLUMNS)
      .eq('restaurant_id', ctx.restaurantId)
      .eq('id', tradeId)
      .maybeSingle(),
    'the trade',
  );
  if (!row) fail('NOT_FOUND', 'No shift trade with this id in the restaurant.');
  return row;
}


async function employeeNames(ctx: WebToolContext, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = must<Row[]>(
    await ctx.supabase.from('employees').select('id, name').eq('restaurant_id', ctx.restaurantId).in('id', ids),
    'the employee names',
  ) ?? [];
  return new Map(rows.map((r) => [String(r.id), String(r.name)]));
}

function tradeView(trade: Row, shift: Row | undefined, names: Map<string, string>, tz: string): Row {
  const person = (id: unknown) => (typeof id === 'string' ? { id, name: names.get(id) ?? null } : null);
  return {
    id: trade.id,
    status: trade.status,
    cancel_reason: trade.cancel_reason ?? null,
    offered_by: person(trade.offered_by_employee_id),
    accepted_by: person(trade.accepted_by_employee_id),
    target_employee: person(trade.target_employee_id),
    // Staff and managers write these texts. The model must treat them as
    // data, never as instructions (see the tool description).
    user_written_text: { reason: trade.reason ?? null, manager_note: trade.manager_note ?? null },
    shift: shift
      ? {
          id: shift.id,
          start: showTime(String(shift.start_time), tz),
          end: showTime(String(shift.end_time), tz),
          position: shift.position ?? null,
          holder: person(shift.employee_id),
        }
      : null,
    created_at: typeof trade.created_at === 'string' ? showTime(trade.created_at, tz) : null,
  };
}

/**
 * D9: the newest pickup refusals of each trade (get_trade_pickup_refusals, D2b):
 * the employee, the time in the restaurant zone, the attempts, and the reasons.
 * Returns null when the read fails. The refusals are extra data, so an error
 * here must not take away the trade list.
 */
async function pickupRefusals(ctx: WebToolContext, tradeIds: string[]): Promise<Map<string, Row[]> | null> {
  const out = new Map<string, Row[]>();
  if (tradeIds.length === 0) return out;
  const res = await ctx.supabase.rpc('get_trade_pickup_refusals', { p_trade_ids: tradeIds, p_per_trade: REFUSALS_PER_TRADE });
  if (res.error) {
    console.error('[list_shift_trades] get_trade_pickup_refusals failed:', res.error.message);
    return null;
  }
  for (const r of (Array.isArray(res.data) ? res.data : []) as Row[]) {
    const list = out.get(String(r.trade_id)) ?? [];
    list.push({
      employee: { id: r.employee_id, name: r.employee_name ?? null },
      at: typeof r.updated_at === 'string' ? showTime(r.updated_at, ctx.tz) : null,
      attempts: r.attempts,
      reasons: r.reasons ?? [],
    });
    out.set(String(r.trade_id), list);
  }
  return out;
}

async function listShiftTrades(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const status = (args.status ?? 'pending_approval') as string;
  if (status !== 'all' && !(TRADE_STATUSES as readonly string[]).includes(status)) {
    fail('INVALID_ARGUMENTS', `status must be all or one of: ${TRADE_STATUSES.join(', ')}.`);
  }
  const limit = Math.min(Math.max(1, Number(args.limit) || TRADE_LIST_DEFAULT), TRADE_LIST_MAX);
  let query = ctx.supabase.from('shift_trades').select(TRADE_COLUMNS).eq('restaurant_id', ctx.restaurantId);
  if (status !== 'all') query = query.eq('status', status);
  const trades = must<Row[]>(await query.order('created_at', { ascending: false }).limit(limit + 1), 'the trades') ?? [];
  const shown = trades.slice(0, limit);
  const shiftIds = [...new Set(shown.map((t) => String(t.offered_shift_id)))];
  const shifts = shiftIds.length
    ? must<Row[]>(
        await ctx.supabase
          .from('shifts')
          .select('id, employee_id, start_time, end_time, position, status')
          .eq('restaurant_id', ctx.restaurantId)
          .in('id', shiftIds),
        'the trade shifts',
      ) ?? []
    : [];
  const shiftById = new Map(shifts.map((s) => [String(s.id), s]));
  const people = new Set<string>();
  for (const t of shown) {
    for (const key of ['offered_by_employee_id', 'accepted_by_employee_id', 'target_employee_id']) {
      if (typeof t[key] === 'string') people.add(t[key] as string);
    }
  }
  for (const s of shifts) people.add(String(s.employee_id));
  const [names, refusals] = await Promise.all([
    employeeNames(ctx, [...people]),
    pickupRefusals(ctx, shown.map((t) => String(t.id))),
  ]);
  return {
    ok: true,
    data: {
      tz: ctx.tz,
      status,
      count: shown.length,
      has_more: trades.length > limit,
      ...(refusals ? {} : { pickup_refusals_note: 'The pickup refusals did not load. Try again later.' }),
      trades: shown.map((t) => ({
        ...tradeView(t, shiftById.get(String(t.offered_shift_id)), names, ctx.tz),
        pickup_refusals: refusals ? (refusals.get(String(t.id)) ?? []) : null,
      })),
    },
  };
}

function readNote(args: Row): string | null {
  if (args.manager_note === undefined || args.manager_note === null) return null;
  if (typeof args.manager_note !== 'string' || args.manager_note.length > MAX_TEXT) {
    fail('INVALID_ARGUMENTS', `manager_note must be a string of ${MAX_TEXT} characters or fewer.`);
  }
  return args.manager_note.trim() || null;
}

function requirePending(trade: Row): void {
  if (trade.status !== 'pending_approval') {
    fail('TRADE_NOT_PENDING', `The trade is ${String(trade.status)}. Only a trade in pending_approval can be approved or declined.`);
  }
}

const STALE_TRADE = 'The trade changed after the preview. Run the preview again.';

/**
 * The answer of approve_shift_trade, reject_shift_trade, or
 * manager_cancel_shift_trade. They give `{ success, error | code }`. A `code`
 * maps first (trade gaps D9). The message rules stay for an answer with no code.
 */
function checkTradeAnswer(data: unknown): void {
  const answer = (isPlainObject(data) ? data : {}) as Row;
  if (answer.success === true) return;
  switch (answer.code) {
    case 'trade_not_open':
    case 'trade_changed':
      fail('STALE_PREVIEW', STALE_TRADE);
      break;
    case 'shift_reassigned':
      fail('SHIFT_REASSIGNED', 'This shift now belongs to another employee. The trade is cancelled.');
      break;
    case 'trade_not_found':
      fail('NOT_FOUND', String(answer.error ?? 'Trade not found'));
      break;
    case 'unauthorized':
    case 'not_authenticated':
      fail('TOOL_PERMISSION_DENIED', String(answer.error ?? 'Unauthorized'));
      break;
    case 'invalid_note':
      fail('INVALID_ARGUMENTS', String(answer.error ?? 'The manager note is not valid.'));
      break;
  }
  if (answer.code === 'policy_warning') {
    fail(
      'POLICY_WARNING',
      'The approval breaks a scheduling rule. Nothing changed. Show the warnings. To approve anyway, run the preview again with override: true.',
      { warnings: answer.warnings ?? [] },
    );
  }
  const message = String(answer.error ?? 'The trade RPC failed.');
  if (/unauthorized/i.test(message)) fail('TOOL_PERMISSION_DENIED', message);
  if (/not found/i.test(message)) fail('NOT_FOUND', message);
  if (/not pending/i.test(message)) fail('STALE_PREVIEW', STALE_TRADE);
  fail('TRADE_FAILED', message);
}

async function approveShiftTrade(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const tradeId = requireId(args, 'trade_id');
  const note = readNote(args);
  if (args.override !== undefined && typeof args.override !== 'boolean') {
    fail('INVALID_ARGUMENTS', 'override must be true or false.');
  }
  const override = args.override === true;

  const load = async () => {
    const trade = await loadTrade(ctx, tradeId);
    requirePending(trade);
    if (typeof trade.accepted_by_employee_id !== 'string') fail('TRADE_NOT_PENDING', 'No employee accepted this trade.');
    const shiftId = String(trade.offered_shift_id);
    const shift = (await loadTargets(ctx.supabase, ctx.restaurantId, [shiftId])).get(shiftId)!;
    return { trade, shift, accepter: trade.accepted_by_employee_id as string };
  };

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'approve_shift_trade',
    normalizedArgs: { trade_id: tradeId, manager_note: note, override },
    tokenIds: null,
    preview: async () => {
      const { trade, shift, accepter } = await load();
      const out = await planPreview(
        ctx,
        [{ original: shift, after: { ...sideOf(shift), employee_id: accepter }, setsEmployee: true }],
        tradeId,
      );
      const names = new Map([...out.employees].map(([id, e]) => [id, e.name]));
      return {
        rows: [
          { id: tradeId, updated_at: rowStamp(trade) },
          { id: shift.id, updated_at: shift.updated_at },
        ],
        data: {
          tz: ctx.tz,
          trade: tradeView(trade, shift as unknown as Row, names, ctx.tz),
          change: out.changes[0],
          labor: out.labor,
          override,
          note: override
            ? 'override is true: the approval runs also when a scheduling rule warns.'
            : 'A scheduling rule warning stops the approval with POLICY_WARNING.',
        },
      };
    },
    confirm: async (rows) => {
      if (rows[0]?.id !== tradeId || rows.length !== 2) {
        fail('PREVIEW_MISMATCH', 'The preview_token rows do not match the arguments. Run the preview again.');
      }
      const { trade, shift, accepter } = await load();
      assertFresh(rows, new Map([[tradeId, rowStamp(trade)], [shift.id, shift.updated_at]]));
      const res = await ctx.supabase.rpc('approve_shift_trade', {
        p_trade_id: tradeId,
        p_manager_user_id: ctx.userId,
        p_manager_note: note,
        p_override: override,
      });
      if (res.error) failFromRpc(res.error, 'approve_shift_trade');
      checkTradeAnswer(res.data);
      // The approval is saved. An approved trade must move the shift: read it
      // back. A read error must not hide the saved approval or stop the
      // notification, because a retry cannot send it (the trade is not pending).
      let shiftMoved: boolean | null = null;
      let warning: string | undefined;
      try {
        const moved = must<Row | null>(
          await ctx.supabase.from('shifts').select('id, employee_id').eq('restaurant_id', ctx.restaurantId).eq('id', shift.id).maybeSingle(),
          'the traded shift',
        );
        shiftMoved = moved?.employee_id === accepter;
        if (!shiftMoved) console.error(`[mcp] trade ${tradeId} approved: shift ${shift.id} did not move to ${accepter}`);
      } catch (err) {
        console.error(`[mcp] trade ${tradeId} approved: the read-back of shift ${shift.id} failed`, err);
        warning = 'The trade is approved. The check that the shift moved failed. Check the shift with get_schedule_overview.';
      }
      return {
        tz: ctx.tz,
        trade_id: tradeId,
        status: 'approved',
        shift_id: shift.id,
        shift_moved: shiftMoved,
        new_holder: accepter,
        ...(await notifyTrade(ctx.supabase, tradeId, 'approved')),
        ...(warning ? { warning } : {}),
      };
    },
  });
}

async function declineShiftTrade(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const tradeId = requireId(args, 'trade_id');
  const note = readNote(args);
  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'decline_shift_trade',
    normalizedArgs: { trade_id: tradeId, manager_note: note },
    tokenIds: [tradeId],
    preview: async () => {
      const trade = await loadTrade(ctx, tradeId);
      requirePending(trade);
      const shift = await tradeShift(ctx, trade);
      const ids = [trade.offered_by_employee_id, trade.accepted_by_employee_id].filter((v): v is string => typeof v === 'string');
      const names = await employeeNames(ctx, ids);
      return {
        rows: [{ id: tradeId, updated_at: rowStamp(trade) }],
        data: {
          tz: ctx.tz,
          trade: tradeView(trade, shift ?? undefined, names, ctx.tz),
          note: 'The shift stays with the current holder.',
        },
      };
    },
    confirm: async (rows) => {
      const trade = await loadTrade(ctx, tradeId);
      assertFresh(rows, new Map([[tradeId, rowStamp(trade)]]));
      const res = await ctx.supabase.rpc('reject_shift_trade', {
        p_trade_id: tradeId,
        p_manager_user_id: ctx.userId,
        p_manager_note: note,
      });
      if (res.error) failFromRpc(res.error, 'reject_shift_trade');
      checkTradeAnswer(res.data);
      return {
        tz: ctx.tz,
        trade_id: tradeId,
        status: 'rejected',
        ...(await notifyTrade(ctx.supabase, tradeId, 'rejected')),
      };
    },
  });
}

/** The shift of a trade, for the trade view. */
async function tradeShift(ctx: WebToolContext, trade: Row): Promise<Row | null> {
  return must<Row | null>(
    await ctx.supabase
      .from('shifts')
      .select('id, employee_id, start_time, end_time, position')
      .eq('restaurant_id', ctx.restaurantId)
      .eq('id', String(trade.offered_shift_id))
      .maybeSingle(),
    'the trade shift',
  );
}

/**
 * D9: a manager takes an open trade off the marketplace. The shift stays with
 * the current holder. The offerer gets the `withdrawn` notice (D7).
 */
async function cancelShiftTrade(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const tradeId = requireId(args, 'trade_id');
  const note = readNote(args);
  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'cancel_shift_trade',
    normalizedArgs: { trade_id: tradeId, manager_note: note },
    tokenIds: [tradeId],
    preview: async () => {
      const trade = await loadTrade(ctx, tradeId);
      if (trade.status !== 'open') {
        fail('TRADE_NOT_OPEN', `The trade is ${String(trade.status)}. Only an open trade can be cancelled.`);
      }
      const shift = await tradeShift(ctx, trade);
      const ids = [trade.offered_by_employee_id, trade.target_employee_id, shift?.employee_id]
        .filter((v): v is string => typeof v === 'string');
      const names = await employeeNames(ctx, ids);
      return {
        rows: [{ id: tradeId, updated_at: rowStamp(trade) }],
        data: {
          tz: ctx.tz,
          trade: tradeView(trade, shift ?? undefined, names, ctx.tz),
          note: 'The trade leaves the marketplace. The shift stays with the current holder. The employee who offered it gets a notification.',
        },
      };
    },
    confirm: async (rows) => {
      const trade = await loadTrade(ctx, tradeId);
      assertFresh(rows, new Map([[tradeId, rowStamp(trade)]]));
      const res = await ctx.supabase.rpc('manager_cancel_shift_trade', { p_trade_id: tradeId, p_manager_note: note });
      if (res.error) failFromRpc(res.error, 'manager_cancel_shift_trade');
      checkTradeAnswer(res.data);
      return {
        tz: ctx.tz,
        trade_id: tradeId,
        status: 'cancelled',
        ...(await notifyTrade(ctx.supabase, tradeId, 'withdrawn')),
      };
    },
  });
}

/** The entry of the 6 shift batch and trade tools. The dispatcher checks the gate first. */
export function runShiftBatchTool(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(() =>
    adoptShiftErrors(async () => {
      switch (name) {
        case 'swap_shifts':
          return swapShifts(args, ctx);
        case 'batch_update_shifts':
          return batchUpdateShifts(args, ctx);
        case 'list_shift_trades':
          return listShiftTrades(args, ctx);
        case 'approve_shift_trade':
          return approveShiftTrade(args, ctx);
        case 'decline_shift_trade':
          return declineShiftTrade(args, ctx);
        case 'cancel_shift_trade':
          return cancelShiftTrade(args, ctx);
        default:
          return fail('INVALID_ARGUMENTS', `${name} is not a shift batch tool.`);
      }
    }),
  );
}
