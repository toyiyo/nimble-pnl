/**
 * The MCP tip tools: set_tip_pool_participants, allocate_tips, and
 * reopen_tip_split. Each tool needs edit:tips and uses the preview and
 * confirm flow.
 *
 * The participant rule is the rule of the web Tips page
 * (labor/tipParticipants.ts). An eligible employee with hours on the split
 * day who gets no share needs an exclusion with a reason. allocate_tips
 * writes the split, the items, and the exclusion rows in one transaction
 * through `mcp_save_tip_split`. Hours are on the restaurant day of the
 * clock-in.
 */

import {
  isTipEligible,
  missingTipParticipants,
  resolveTipParticipants,
  type TipParticipantEmployee,
} from './labor/tipParticipants.ts';
import { parseWorkPeriods } from './labor/payrollCalculations.ts';
import type { LaborTimePunch } from './labor/types.ts';
import { businessDayRangeToInstants, toBusinessDay } from './labor/restaurantClock.ts';
import { canonicalArgsHash } from './mcpShiftTemplateTools.ts';
import { sameInstant } from './mcpScheduleWritePreview.ts';
import {
  dollars,
  fail,
  failFromRpc,
  isPlainObject,
  must,
  requireDay,
  requireId,
  runHandler,
  runWriteFlow,
  stampOf,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';

const EMPLOYEE_COLUMNS = 'id, name, position, status, compensation_type, tip_eligible';
const SPLIT_COLUMNS = 'id, split_date, status, total_amount, share_method, tip_source, notes, updated_at, created_at';
/** The clock-out of a late shift can fall on the next day. */
const LOOKAHEAD_MS = 18 * 3_600_000;
const MAX_REASON = 500;
const MAX_NOTES = 500;
/** One hundred thousand dollars, in cents. A higher total is a typo. */
const MAX_TOTAL_CENTS = 10_000_000;

type Row = Record<string, unknown>;
type Employee = TipParticipantEmployee & { position?: string | null };

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

async function loadEmployees(ctx: WebToolContext): Promise<Employee[]> {
  return (
    must<Employee[]>(
      await ctx.supabase
        .from('employees')
        .select(EMPLOYEE_COLUMNS)
        .eq('restaurant_id', ctx.restaurantId)
        .order('name', { ascending: true })
        .limit(2000),
      'the employees',
    ) ?? []
  );
}

async function loadSettings(ctx: WebToolContext): Promise<Row | null> {
  return must<Row | null>(
    await ctx.supabase
      .from('tip_pool_settings')
      .select('id, enabled_employee_ids, share_method, tip_source, updated_at')
      .eq('restaurant_id', ctx.restaurantId)
      .eq('active', true)
      .maybeSingle(),
    'the tip pool settings',
  );
}

/** The worked hours of each employee on the restaurant day, by the day of the clock-in. */
export async function hoursOnDay(ctx: WebToolContext, day: string): Promise<Record<string, number>> {
  const { start, end } = businessDayRangeToInstants(day, day, ctx.tz);
  const punches =
    must<LaborTimePunch[]>(
      await ctx.supabase
        .from('time_punches')
        .select('id, employee_id, restaurant_id, punch_time, punch_type')
        .eq('restaurant_id', ctx.restaurantId)
        .gte('punch_time', start.toISOString())
        .lte('punch_time', new Date(end.getTime() + LOOKAHEAD_MS).toISOString())
        .order('punch_time', { ascending: true })
        .limit(5000),
      'the time punches',
    ) ?? [];
  const byEmployee = new Map<string, LaborTimePunch[]>();
  for (const p of punches) byEmployee.set(p.employee_id, [...(byEmployee.get(p.employee_id) ?? []), p]);
  const hours: Record<string, number> = {};
  for (const [id, list] of byEmployee) {
    const { periods } = parseWorkPeriods(list, ctx.tz);
    const total = periods
      .filter((p) => !p.isBreak && toBusinessDay(p.clockIn ?? p.startTime, ctx.tz) === day)
      .reduce((sum, p) => sum + p.hours, 0);
    if (total > 0) hours[id] = Math.round(total * 100) / 100;
  }
  return hours;
}

/**
 * Splits `totalCents` by `weights` with the largest remainder, as
 * `distributeByRatio` in src/utils/tipPooling.ts. All weights 0 gives an even
 * split. Ties give the odd cent to the last item.
 */
export function splitByWeights(totalCents: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  const w = sum > 0 ? weights : weights.map(() => 1);
  const wSum = sum > 0 ? sum : weights.length;
  const exact = w.map((x) => (totalCents * x) / wSum);
  const amounts = exact.map(Math.floor);
  let remainder = totalCents - amounts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || b.index - a.index);
  for (let k = 0; remainder > 0; k++, remainder--) amounts[order[k % order.length].index] += 1;
  return amounts;
}

function readReasonList(args: Row): Map<string, string> {
  const out = new Map<string, string>();
  if (args.exclude === undefined) return out;
  if (!Array.isArray(args.exclude)) fail('INVALID_ARGUMENTS', 'exclude must be a list of { employee_id, reason }.');
  for (const [i, item] of (args.exclude as unknown[]).entries()) {
    if (!isPlainObject(item)) fail('INVALID_ARGUMENTS', `exclude ${i + 1} must be an object.`);
    const id = requireId(item, 'employee_id');
    const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
    if (!reason) fail('INVALID_ARGUMENTS', `exclude ${i + 1}: reason is required.`);
    if (reason.length > MAX_REASON) fail('INVALID_ARGUMENTS', `exclude ${i + 1}: reason must be ${MAX_REASON} characters or fewer.`);
    if (out.has(id)) fail('INVALID_ARGUMENTS', `exclude ${i + 1}: employee ${id} occurs more than one time.`);
    out.set(id, reason);
  }
  return out;
}

function readCents(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail('INVALID_ARGUMENTS', `${what} must be a dollar amount of 0 or more.`);
  const cents = Math.round(value * 100);
  if (cents > MAX_TOTAL_CENTS) fail('INVALID_ARGUMENTS', `${what} is too large.`);
  return cents;
}

// ---------------------------------------------------------------------------
// set_tip_pool_participants
// ---------------------------------------------------------------------------

async function setTipPoolParticipants(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  if (!Array.isArray(args.employee_ids)) fail('INVALID_ARGUMENTS', 'employee_ids must be a list of employee ids.');
  const ids = [...new Set((args.employee_ids as unknown[]).map((_, i) => requireId(args.employee_ids as Row, String(i))))].sort();

  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'set_tip_pool_participants',
    normalizedArgs: { employee_ids: ids },
    tokenIds: null,
    preview: async () => {
      const [settings, employees] = await Promise.all([loadSettings(ctx), loadEmployees(ctx)]);
      if (!settings) fail('NOT_FOUND', 'The restaurant has no tip pool settings. Save them on the Tips page first.');
      const byId = new Map(employees.map((e) => [e.id, e]));
      for (const id of ids) {
        const e = byId.get(id);
        if (!e) fail('NOT_FOUND', `No employee ${id} in this restaurant.`);
        if (!isTipEligible(e)) fail('INVALID_ARGUMENTS', `${e.name} is not tip eligible (inactive, salaried, or not tip eligible).`);
      }
      const before = ((settings.enabled_employee_ids as string[] | null) ?? []).filter((id) => byId.has(id));
      const name = (id: string) => ({ id, name: byId.get(id)?.name ?? null });
      return {
        rows: [{ id: String(settings.id), updated_at: String(settings.updated_at) }],
        data: {
          tz: ctx.tz,
          team: ids.map(name),
          added: ids.filter((id) => !before.includes(id)).map(name),
          removed: before.filter((id) => !ids.includes(id)).map(name),
          note:
            'The saved team is the default list of a split. An eligible employee with hours on the split day is ' +
            'added to the split also when not in the team, unless excluded with a reason.',
        },
      };
    },
    confirm: async (rows) => {
      const settingsId = rows[0]?.id;
      if (!settingsId || rows.length !== 1) fail('PREVIEW_MISMATCH', 'The preview_token does not match. Run the preview again.');
      const res = await ctx.supabase
        .from('tip_pool_settings')
        .update({ enabled_employee_ids: ids, updated_at: ctx.now.toISOString() })
        .eq('id', settingsId)
        .eq('restaurant_id', ctx.restaurantId)
        .eq('updated_at', stampOf(rows, settingsId))
        .select('id');
      if (res.error) failFromRpc(res.error, 'tip_pool_settings update');
      if ((res.data ?? []).length === 0) fail('STALE_PREVIEW', 'The tip pool settings changed after the preview. Run the preview again.');
      return { tz: ctx.tz, team_size: ids.length };
    },
  });
}

// ---------------------------------------------------------------------------
// allocate_tips
// ---------------------------------------------------------------------------

interface AllocateInput {
  day: string;
  totalCents: number;
  method: 'hours' | 'manual';
  manual: Map<string, number> | null;
  exclude: Map<string, string>;
  status: 'draft' | 'approved';
  tipSource: 'manual' | 'pos';
  notes: string | null;
}

function readAllocate(args: Row): AllocateInput {
  const day = requireDay(args, 'split_date');
  const totalCents = readCents(args.total_amount, 'total_amount');
  const method = args.share_method ?? 'hours';
  if (method !== 'hours' && method !== 'manual') {
    fail('INVALID_ARGUMENTS', 'share_method must be hours or manual. Use the Tips page for a role split.');
  }
  let manual: Map<string, number> | null = null;
  if (method === 'manual') {
    if (!Array.isArray(args.amounts) || args.amounts.length === 0) {
      fail('INVALID_ARGUMENTS', 'A manual split needs amounts: a list of { employee_id, amount }.');
    }
    manual = new Map();
    for (const [i, item] of (args.amounts as unknown[]).entries()) {
      if (!isPlainObject(item)) fail('INVALID_ARGUMENTS', `amounts ${i + 1} must be an object.`);
      const id = requireId(item, 'employee_id');
      if (manual.has(id)) fail('INVALID_ARGUMENTS', `amounts ${i + 1}: employee ${id} occurs more than one time.`);
      manual.set(id, readCents(item.amount, `amounts ${i + 1}: amount`));
    }
    const sum = [...manual.values()].reduce((a, b) => a + b, 0);
    if (sum !== totalCents) {
      fail('INVALID_ARGUMENTS', `The amounts add up to $${(sum / 100).toFixed(2)}, not the total $${(totalCents / 100).toFixed(2)}.`);
    }
  } else if (args.amounts !== undefined) {
    fail('INVALID_ARGUMENTS', 'amounts is only for share_method manual.');
  }
  const status = args.status ?? 'draft';
  if (status !== 'draft' && status !== 'approved') fail('INVALID_ARGUMENTS', 'status must be draft or approved.');
  const tipSource = args.tip_source ?? 'manual';
  if (tipSource !== 'manual' && tipSource !== 'pos') fail('INVALID_ARGUMENTS', 'tip_source must be manual or pos.');
  let notes: string | null = null;
  if (args.notes !== undefined && args.notes !== null) {
    if (typeof args.notes !== 'string' || args.notes.length > MAX_NOTES) fail('INVALID_ARGUMENTS', `notes must be ${MAX_NOTES} characters or fewer.`);
    notes = args.notes.trim() || null;
  }
  return { day, totalCents, method, manual, exclude: readReasonList(args), status, tipSource, notes };
}

interface Plan {
  split: Row | null;
  items: { employee_id: string; amount: number; hours_worked: number | null; role: string | null; manually_edited: boolean }[];
  exclusions: { employee_id: string; reason: string }[];
  view: Row;
}

async function previousSplitIds(ctx: WebToolContext, day: string): Promise<string[] | null> {
  const prev = must<Row | null>(
    await ctx.supabase
      .from('tip_splits')
      .select('id')
      .eq('restaurant_id', ctx.restaurantId)
      .lt('split_date', day)
      .order('split_date', { ascending: false })
      .limit(1)
      .maybeSingle(),
    'the previous split',
  );
  if (!prev) return null;
  const items = must<Row[]>(
    await ctx.supabase.from('tip_split_items').select('employee_id').eq('tip_split_id', String(prev.id)),
    'the previous split items',
  ) ?? [];
  return items.map((i) => String(i.employee_id));
}

async function planAllocation(ctx: WebToolContext, input: AllocateInput): Promise<Plan> {
  const [employees, settings, hours, previous, split] = await Promise.all([
    loadEmployees(ctx),
    loadSettings(ctx),
    hoursOnDay(ctx, input.day),
    previousSplitIds(ctx, input.day),
    ctx.supabase
      .from('tip_splits')
      .select(SPLIT_COLUMNS)
      .eq('restaurant_id', ctx.restaurantId)
      .eq('split_date', input.day)
      .maybeSingle()
      .then((res: { data: Row | null; error: { message: string; code?: string } | null }) => must<Row | null>(res, 'the split')),
  ]);
  if (split && split.status === 'archived') fail('TIP_SPLIT_LOCKED', `The tip split of ${input.day} is archived and locked for payroll.`);
  if (split && split.status === 'approved') {
    fail('TIP_SPLIT_APPROVED', `The tip split of ${input.day} is approved. Reopen it with reopen_tip_split first.`);
  }

  const byId = new Map(employees.map((e) => [e.id, e]));
  for (const id of [...input.exclude.keys(), ...(input.manual?.keys() ?? [])]) {
    if (!byId.has(id)) fail('NOT_FOUND', `No employee ${id} in this restaurant.`);
  }
  for (const id of input.exclude.keys()) {
    const e = byId.get(id)!;
    if (!isTipEligible(e) || !(hours[id] > 0)) {
      fail('INVALID_ARGUMENTS', `${e.name} is not a tip-eligible employee with hours on ${input.day}. No exclusion is needed.`);
    }
    if (input.manual?.has(id)) fail('INVALID_ARGUMENTS', `${e.name} has an amount and an exclusion.`);
  }

  let shares: Map<string, number>;
  if (input.manual) {
    for (const id of input.manual.keys()) {
      if (!isTipEligible(byId.get(id)!)) fail('INVALID_ARGUMENTS', `${byId.get(id)!.name} is not tip eligible.`);
    }
    shares = input.manual;
  } else {
    const { selectedIds } = resolveTipParticipants({
      employees,
      savedTeamIds: ((settings?.enabled_employee_ids as string[] | null) ?? []),
      hoursByEmployee: hours,
      excludedIds: [...input.exclude.keys()],
      previousSplitEmployeeIds: previous,
    });
    const amounts = splitByWeights(input.totalCents, selectedIds.map((id) => hours[id] ?? 0));
    shares = new Map(selectedIds.map((id, i) => [id, amounts[i]]));
  }

  const missing = missingTipParticipants({
    employees,
    hoursByEmployee: hours,
    shareCentsByEmployee: Object.fromEntries(shares),
    excludedIds: [...input.exclude.keys()],
  });
  if (missing.length > 0) {
    fail(
      'TIP_PARTICIPANT_MISSING',
      'Tip-eligible employees with hours get no share. Give each one a share, or add them to exclude with a reason.',
      { missing },
    );
  }
  const items = [...shares]
    .filter(([, amount]) => amount > 0)
    .map(([id, amount]) => ({
      employee_id: id,
      amount,
      hours_worked: hours[id] ?? null,
      role: byId.get(id)?.position ?? null,
      manually_edited: input.manual !== null,
    }));
  if (input.status === 'approved' && (items.length === 0 || input.totalCents === 0)) {
    fail('INVALID_ARGUMENTS', 'An approved split needs shares and a total more than $0.');
  }
  const exclusions = [...input.exclude].map(([employee_id, reason]) => ({ employee_id, reason }));
  return {
    split,
    items,
    exclusions,
    view: {
      tz: ctx.tz,
      split_date: input.day,
      existing_split: split ? { id: split.id, status: split.status, total: dollars(split.total_amount as number) } : null,
      total: dollars(input.totalCents),
      share_method: input.method,
      status: input.status,
      shares: items.map((i) => ({
        employee: { id: i.employee_id, name: byId.get(i.employee_id)?.name ?? null },
        hours: i.hours_worked,
        amount: dollars(i.amount),
      })),
      excluded: exclusions.map((x) => ({
        employee: { id: x.employee_id, name: byId.get(x.employee_id)?.name ?? null },
        hours: hours[x.employee_id] ?? 0,
        reason: x.reason,
      })),
    },
  };
}

const SPLIT_KEY = (day: string) => `split:${day}`;

async function allocateTips(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const input = readAllocate(args);
  const normalized = {
    split_date: input.day,
    total: input.totalCents,
    method: input.method,
    amounts: input.manual ? [...input.manual].sort() : null,
    exclude: [...input.exclude].sort(),
    status: input.status,
    tip_source: input.tipSource,
    notes: input.notes,
  };
  const planHash = (plan: Plan) => canonicalArgsHash({ items: plan.items, exclusions: plan.exclusions });

  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'allocate_tips',
    normalizedArgs: normalized,
    tokenIds: [SPLIT_KEY(input.day)],
    preview: async () => {
      const plan = await planAllocation(ctx, input);
      return {
        // The row holds the split stamp ('none' for a new split) and a hash of
        // the shares, so new hours after the preview give STALE_PREVIEW.
        rows: [{
          id: SPLIT_KEY(input.day),
          updated_at: plan.split ? String(plan.split.updated_at ?? plan.split.created_at) : 'none',
          claims_hash: await planHash(plan),
          shifts_hash: plan.split ? String(plan.split.id) : 'none',
        }],
        data: plan.view,
      };
    },
    confirm: async (rows) => {
      const plan = await planAllocation(ctx, input);
      const row = rows[0];
      const splitId = plan.split ? String(plan.split.id) : 'none';
      const stamp = plan.split ? String(plan.split.updated_at ?? plan.split.created_at) : 'none';
      const fresh =
        row.shifts_hash === splitId &&
        (stamp === 'none' ? row.updated_at === 'none' : sameInstant(row.updated_at, stamp)) &&
        row.claims_hash === (await planHash(plan));
      if (!fresh) fail('STALE_PREVIEW', 'The split, the hours, or the team changed after the preview. Run the preview again.');
      const res = await ctx.supabase.rpc('mcp_save_tip_split', {
        p_restaurant_id: ctx.restaurantId,
        p_split_date: input.day,
        p_expected_split_id: plan.split ? plan.split.id : null,
        p_expected_updated_at: plan.split ? row.updated_at : null,
        p_total_amount: input.totalCents,
        p_share_method: input.method,
        p_tip_source: input.tipSource,
        p_notes: input.notes,
        p_status: input.status,
        p_items: plan.items,
        p_exclusions: plan.exclusions,
      });
      if (res.error) {
        if (res.error.code === 'P0001') fail('TIP_SPLIT_LOCKED', res.error.message ?? 'The split is approved or archived.');
        failFromRpc(res.error, 'mcp_save_tip_split');
      }
      const data = (res.data ?? {}) as Row;
      return {
        tz: ctx.tz,
        split_id: data.split_id ?? null,
        split_date: input.day,
        status: input.status,
        shares: plan.items.length,
        exclusions: plan.exclusions.length,
      };
    },
  });
}

// ---------------------------------------------------------------------------
// reopen_tip_split
// ---------------------------------------------------------------------------

async function loadSplit(ctx: WebToolContext, id: string): Promise<Row> {
  const split = must<Row | null>(
    await ctx.supabase.from('tip_splits').select(SPLIT_COLUMNS).eq('restaurant_id', ctx.restaurantId).eq('id', id).maybeSingle(),
    'the tip split',
  );
  if (!split) fail('NOT_FOUND', 'No tip split with this id in the restaurant.');
  return split;
}

function requireApproved(split: Row): void {
  if (split.status === 'archived') fail('TIP_SPLIT_LOCKED', 'The tip split is archived and locked for payroll. It cannot be reopened.');
  if (split.status !== 'approved') fail('INVALID_ARGUMENTS', `The tip split is ${String(split.status)}. Only an approved split can be reopened.`);
}

async function reopenTipSplit(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const splitId = requireId(args, 'split_id');
  return runWriteFlow(ctx.supabase, args, ctx.now, {
    tool: 'reopen_tip_split',
    normalizedArgs: { split_id: splitId },
    tokenIds: [splitId],
    preview: async () => {
      const split = await loadSplit(ctx, splitId);
      requireApproved(split);
      return {
        rows: [{ id: splitId, updated_at: String(split.updated_at ?? split.created_at) }],
        data: {
          tz: ctx.tz,
          split: { id: splitId, split_date: split.split_date, total: dollars(split.total_amount as number), status: split.status },
          new_status: 'draft',
          note: 'A draft split is not in payroll until it is approved again.',
        },
      };
    },
    confirm: async (rows) => {
      const res = await ctx.supabase
        .from('tip_splits')
        .update({ status: 'draft', approved_by: null, approved_at: null })
        .eq('id', splitId)
        .eq('restaurant_id', ctx.restaurantId)
        .eq('status', 'approved')
        .eq('updated_at', stampOf(rows, splitId))
        .select('id');
      if (res.error) {
        if (res.error.code === 'P0001') fail('TIP_SPLIT_LOCKED', 'The tip split is archived and locked for payroll.');
        failFromRpc(res.error, 'tip_splits update');
      }
      if ((res.data ?? []).length === 0) {
        const now = await loadSplit(ctx, splitId);
        requireApproved(now);
        fail('STALE_PREVIEW', 'The tip split changed after the preview. Run the preview again.');
      }
      return { tz: ctx.tz, split_id: splitId, status: 'draft' };
    },
  });
}

/** The entry of the 3 tip tools. The dispatcher checks edit:tips first. */
export function runTipTool(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    switch (name) {
      case 'set_tip_pool_participants':
        return setTipPoolParticipants(args, ctx);
      case 'allocate_tips':
        return allocateTips(args, ctx);
      case 'reopen_tip_split':
        return reopenTipSplit(args, ctx);
      default:
        return fail('INVALID_ARGUMENTS', `${name} is not a tip tool.`);
    }
  });
}
