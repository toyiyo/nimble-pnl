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
 * clock-in, rounded to 1 decimal as on the Tips page.
 *
 * allocate_tips uses the split math of the Tips page (labor/tipSplitMath.ts):
 * the hours method and the role percentage guarantees of a full pool. It
 * refuses a percentage_contribution pool, because that pool also writes
 * server earnings and pool allocations that this tool does not write.
 */

import {
  isTipEligible,
  missingTipParticipants,
  resolveTipParticipants,
  type TipParticipantEmployee,
} from './labor/tipParticipants.ts';
import { fetchPunchPages } from './labor/fetchPunchPages.ts';
import {
  calculateTipSplitByHours,
  calculateTipSplitWithGuarantees,
  ruleAppliesTo,
  type GuaranteedParticipant,
  type RoleAllocationRule,
} from './labor/tipSplitMath.ts';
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
  MAX_TEXT,
  readAllRows,
  must,
  requireDay,
  requireId,
  rowStamp,
  runHandler,
  runWriteFlow,
  stampOf,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';

const EMPLOYEE_COLUMNS = 'id, name, position, status, compensation_type, tip_eligible';
const SETTINGS_COLUMNS = 'id, enabled_employee_ids, share_method, tip_source, pooling_model, role_percentages, updated_at';
const SPLIT_COLUMNS = 'id, split_date, status, total_amount, share_method, tip_source, notes, updated_at, created_at';
/** The clock-out of a late shift can fall on the next day. */
const LOOKAHEAD_MS = 18 * 3_600_000;
/** One hundred thousand dollars, in cents. A higher total is a typo. */
const MAX_TOTAL_CENTS = 10_000_000;

type Row = Record<string, unknown>;
type Employee = TipParticipantEmployee & { position?: string | null };

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

/** All employees of the restaurant, page by page: one read stops at max_rows. */
function loadEmployees(ctx: WebToolContext): Promise<Employee[]> {
  return readAllRows<Employee>(
    (from, to) =>
      ctx.supabase
        .from('employees')
        .select(EMPLOYEE_COLUMNS)
        .eq('restaurant_id', ctx.restaurantId)
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    'the employees',
  );
}

async function loadSettings(ctx: WebToolContext): Promise<Row | null> {
  return must<Row | null>(
    await ctx.supabase
      .from('tip_pool_settings')
      .select(SETTINGS_COLUMNS)
      .eq('restaurant_id', ctx.restaurantId)
      .eq('active', true)
      .maybeSingle(),
    'the tip pool settings',
  );
}

/** The worked hours of each employee on the restaurant day, by the day of the clock-in. */
export async function hoursOnDay(ctx: WebToolContext, day: string): Promise<Record<string, number>> {
  const { start, end } = businessDayRangeToInstants(day, day, ctx.tz);
  const punches = await fetchPunchPages(
    ctx.supabase,
    ctx.restaurantId,
    start.toISOString(),
    new Date(end.getTime() + LOOKAHEAD_MS).toISOString(),
  );
  const byEmployee = new Map<string, LaborTimePunch[]>();
  for (const p of punches) byEmployee.set(p.employee_id, [...(byEmployee.get(p.employee_id) ?? []), p]);
  const hours: Record<string, number> = {};
  for (const [id, list] of byEmployee) {
    const { periods } = parseWorkPeriods(list, ctx.tz);
    const total = periods
      .filter((p) => !p.isBreak && toBusinessDay(p.clockIn ?? p.startTime, ctx.tz) === day)
      .reduce((sum, p) => sum + p.hours, 0);
    // 1 decimal, as hoursFromPunches (src/utils/tipHours.ts) on the Tips page.
    const rounded = Math.round(total * 10) / 10;
    if (rounded > 0) hours[id] = rounded;
  }
  return hours;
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
    if (reason.length > MAX_TEXT) fail('INVALID_ARGUMENTS', `exclude ${i + 1}: reason must be ${MAX_TEXT} characters or fewer.`);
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
  const ids = readIdList(args, 'employee_ids');

  return runWriteFlow(ctx, args, ctx.now, {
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

type ShareMethod = 'hours' | 'manual';
type TipSource = 'manual' | 'pos';

interface AllocateInput {
  day: string;
  totalCents: number;
  /** null: the saved share method of the tip pool. */
  method: ShareMethod | null;
  manual: Map<string, number> | null;
  exclude: Map<string, string>;
  /** Stored exclusions of the draft to remove. */
  putBack: string[];
  /** true: punch hours for all. false: the typed hours of the draft win. */
  recomputeHours: boolean;
  status: 'draft' | 'approved';
  /** null: the saved tip source of the tip pool. */
  tipSource: TipSource | null;
  notes: string | null;
}

function readIdList(args: Row, key: string): string[] {
  const value = args[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('INVALID_ARGUMENTS', `${key} must be a list of employee ids.`);
  return [...new Set(value.map((v, i) => requireId({ [`${key}[${i}]`]: v }, `${key}[${i}]`)))].sort((a, b) => a.localeCompare(b));
}

function readAllocate(args: Row): AllocateInput {
  const day = requireDay(args, 'split_date');
  const totalCents = readCents(args.total_amount, 'total_amount');
  // The Tips page saves a split only for a total above $0 (its review step).
  if (totalCents === 0) fail('INVALID_ARGUMENTS', 'total_amount must be more than $0. There are no tips to split.');
  const method = args.share_method ?? null;
  if (method !== null && method !== 'hours' && method !== 'manual') {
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
  const tipSource = args.tip_source ?? null;
  if (tipSource !== null && tipSource !== 'manual' && tipSource !== 'pos') fail('INVALID_ARGUMENTS', 'tip_source must be manual or pos.');
  let notes: string | null = null;
  if (args.notes !== undefined && args.notes !== null) {
    if (typeof args.notes !== 'string' || args.notes.length > MAX_TEXT) fail('INVALID_ARGUMENTS', `notes must be ${MAX_TEXT} characters or fewer.`);
    notes = args.notes.trim() || null;
  }
  if (args.recompute_hours !== undefined && typeof args.recompute_hours !== 'boolean') {
    fail('INVALID_ARGUMENTS', 'recompute_hours must be true or false.');
  }
  return {
    day,
    totalCents,
    method: method as ShareMethod | null,
    manual,
    exclude: readReasonList(args),
    putBack: readIdList(args, 'put_back'),
    recomputeHours: args.recompute_hours === true,
    status,
    tipSource: tipSource as TipSource | null,
    notes,
  };
}

interface PlanItem {
  employee_id: string;
  amount: number;
  hours_worked: number | null;
  role: string | null;
  manually_edited: boolean;
  applied_rule: RoleAllocationRule | null;
}

interface Plan {
  split: Row | null;
  method: ShareMethod;
  tipSource: TipSource;
  /** The paid shares. */
  items: PlanItem[];
  /** The items to save: the paid shares and the 0-cent rows of typed 0 hours. */
  saveItems: PlanItem[];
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

async function loadSplitOfDay(ctx: WebToolContext, day: string): Promise<Row | null> {
  return must<Row | null>(
    await ctx.supabase
      .from('tip_splits')
      .select(SPLIT_COLUMNS)
      .eq('restaurant_id', ctx.restaurantId)
      .eq('split_date', day)
      .maybeSingle(),
    'the split',
  );
}

/** The typed hours and the stored exclusions of a draft split. */
interface DraftState {
  hours: Map<string, number>;
  exclusions: Map<string, string>;
}

async function loadDraftState(ctx: WebToolContext, splitId: string): Promise<DraftState> {
  const [items, exclusions] = await Promise.all([
    ctx.supabase.from('tip_split_items').select('employee_id, hours_worked').eq('tip_split_id', splitId),
    ctx.supabase
      .from('tip_split_exclusions')
      .select('employee_id, reason')
      .eq('tip_split_id', splitId)
      .eq('restaurant_id', ctx.restaurantId),
  ]);
  const hours = new Map<string, number>();
  for (const item of must<Row[]>(items, 'the draft items') ?? []) {
    if (item.hours_worked !== null && item.hours_worked !== undefined) hours.set(String(item.employee_id), Number(item.hours_worked));
  }
  const stored = new Map<string, string>();
  for (const x of must<Row[]>(exclusions, 'the draft exclusions') ?? []) stored.set(String(x.employee_id), String(x.reason));
  return { hours, exclusions: stored };
}

/** The share method and the tip source of the split: the args, else the saved pool settings. */
function resolvePool(settings: Row | null, input: AllocateInput): { method: ShareMethod; tipSource: TipSource; rules: Record<string, RoleAllocationRule> } {
  if ((settings?.pooling_model ?? 'full_pool') !== 'full_pool') {
    fail(
      'TIP_POOL_UNSUPPORTED',
      'The tip pool uses percentage contribution. allocate_tips supports only a full pool, because a percentage ' +
        'contribution split also saves server earnings and pool allocations. Use the Tips page.',
    );
  }
  let method = input.method;
  if (method === null) {
    const saved = settings?.share_method;
    if (saved === 'role') {
      fail(
        'INVALID_ARGUMENTS',
        'The saved share method of the tip pool is role. allocate_tips does not do a role split. ' +
          'Send share_method hours or manual, or use the Tips page.',
      );
    }
    // A saved manual split needs the amounts. Do not change it to an hours
    // split with no word.
    if (saved === 'manual') {
      fail(
        'INVALID_ARGUMENTS',
        'The saved share method of the tip pool is manual. Send share_method manual with amounts, ' +
          'or share_method hours for an hours split.',
      );
    }
    method = 'hours';
  }
  const savedSource = settings?.tip_source === 'pos' ? 'pos' : 'manual';
  const rules = (settings?.role_percentages ?? {}) as Record<string, RoleAllocationRule>;
  return { method, tipSource: input.tipSource ?? savedSource, rules };
}

/**
 * The shares of an hours split, with the role percentage guarantees, as the
 * Tips page calculates them (src/pages/Tips.tsx, guaranteedParticipants).
 */
function hoursShares(
  totalCents: number,
  selectedIds: string[],
  byId: Map<string, Employee>,
  hours: Record<string, number>,
  rules: Record<string, RoleAllocationRule>,
) {
  const participants: GuaranteedParticipant[] = selectedIds.map((id) => {
    const e = byId.get(id)!;
    const h = hours[id] ?? 0;
    const rule = e.position ? rules[e.position] : undefined;
    return {
      id,
      name: e.name,
      hours: h,
      role: e.position ?? undefined,
      rule: ruleAppliesTo(rule, { poolingModel: 'full_pool', shareMethod: 'hours', hours: h }) ? rule : undefined,
    };
  });
  return calculateTipSplitWithGuarantees(totalCents, participants, (pool, subset) =>
    calculateTipSplitByHours(pool, subset.map((p) => ({ id: p.id, name: p.name, hours: p.hours ?? 0 }))),
  );
}

async function planAllocation(ctx: WebToolContext, input: AllocateInput): Promise<Plan> {
  const [employees, settings, punchHours, previous, split] = await Promise.all([
    loadEmployees(ctx),
    loadSettings(ctx),
    hoursOnDay(ctx, input.day),
    previousSplitIds(ctx, input.day),
    loadSplitOfDay(ctx, input.day),
  ]);
  if (split && split.status === 'archived') fail('TIP_SPLIT_LOCKED', `The tip split of ${input.day} is archived and locked for payroll.`);
  if (split && split.status === 'approved') {
    fail('TIP_SPLIT_APPROVED', `The tip split of ${input.day} is approved. Reopen it with reopen_tip_split first.`);
  }
  const pool = resolvePool(settings, input);
  const byId = new Map(employees.map((e) => [e.id, e]));
  const nameOf = (id: string) => ({ id, name: byId.get(id)?.name ?? null });

  // A draft keeps the hours that a manager typed and the stored exclusion
  // reasons, as the Tips page does when it opens a draft.
  const draft = split ? await loadDraftState(ctx, String(split.id)) : null;
  const hours: Record<string, number> = { ...punchHours };
  const draftHoursKept: Row[] = [];
  if (draft && !input.recomputeHours) {
    for (const [id, h] of draft.hours) {
      if (h !== (punchHours[id] ?? 0)) draftHoursKept.push({ employee: nameOf(id), hours: h, punch_hours: punchHours[id] ?? 0 });
      if (h > 0) hours[id] = h;
      else delete hours[id];
    }
  }
  const hasHours = (id: string) => (hours[id] ?? 0) > 0;

  for (const id of [...input.exclude.keys(), ...(input.manual?.keys() ?? []), ...input.putBack]) {
    if (!byId.has(id)) fail('NOT_FOUND', `No employee ${id} in this restaurant.`);
  }
  for (const id of input.putBack) {
    if (!draft?.exclusions.has(id)) fail('INVALID_ARGUMENTS', `${byId.get(id)!.name} has no stored exclusion on ${input.day}.`);
    if (input.exclude.has(id)) fail('INVALID_ARGUMENTS', `${byId.get(id)!.name} is in put_back and in exclude.`);
  }
  for (const id of input.exclude.keys()) {
    const e = byId.get(id)!;
    if (!isTipEligible(e) || !hasHours(id)) {
      fail('INVALID_ARGUMENTS', `${e.name} is not a tip-eligible employee with hours on ${input.day}. No exclusion is needed.`);
    }
    if (input.manual?.has(id)) fail('INVALID_ARGUMENTS', `${e.name} has an amount and an exclusion.`);
  }

  // The exclusions: the stored ones of the draft that still apply, then the
  // ones of the call. A reason in the call replaces the stored reason.
  const exclude = new Map<string, { reason: string; fromDraft: boolean }>();
  const putBack: Row[] = [];
  const droppedStored: Row[] = [];
  for (const [id, reason] of draft?.exclusions ?? []) {
    const e = byId.get(id);
    if (input.putBack.includes(id)) putBack.push({ employee: nameOf(id), reason });
    // A stored reason stays when the hours are 0 now, as on the Tips page. A
    // corrected punch can bring the hours back: the person must not enter
    // the pool with no put_back.
    else if (!e || !isTipEligible(e) || input.manual?.has(id)) droppedStored.push({ employee: nameOf(id), reason });
    else exclude.set(id, { reason, fromDraft: true });
  }
  for (const [id, reason] of input.exclude) exclude.set(id, { reason, fromDraft: false });
  const excludedIds = [...exclude.keys()];

  const shares = new Map<string, { amount: number; rule: RoleAllocationRule | null }>();
  const notes: string[] = [];
  if (input.manual) {
    for (const id of input.manual.keys()) {
      if (!isTipEligible(byId.get(id)!)) fail('INVALID_ARGUMENTS', `${byId.get(id)!.name} is not tip eligible.`);
    }
    for (const [id, amount] of input.manual) shares.set(id, { amount, rule: null });
  } else {
    const { selectedIds } = resolveTipParticipants({
      employees,
      savedTeamIds: ((settings?.enabled_employee_ids as string[] | null) ?? []),
      hoursByEmployee: hours,
      excludedIds,
      previousSplitEmployeeIds: previous,
    });
    const result = hoursShares(input.totalCents, selectedIds, byId, hours, pool.rules);
    for (const s of result.shares) shares.set(s.employeeId, { amount: s.amountCents, rule: s.appliedRule ?? null });
    if (result.scaledDownFactor !== null) {
      notes.push('The role guarantees add up to more than the total. Each guarantee is scaled down by the same factor.');
    }
    if (result.redistributedLeftoverCents > 0) {
      notes.push('Only employees with a fixed role percentage worked. The rest of the total goes to them by their percentages.');
    }
  }

  const missing = missingTipParticipants({
    employees,
    hoursByEmployee: hours,
    shareCentsByEmployee: Object.fromEntries([...shares].map(([id, s]) => [id, s.amount])),
    excludedIds,
  });
  if (missing.length > 0) {
    fail(
      'TIP_PARTICIPANT_MISSING',
      'Tip-eligible employees with hours get no share. Give each one a share, or add them to exclude with a reason.',
      { missing },
    );
  }
  const items: PlanItem[] = [...shares]
    .filter(([, s]) => s.amount > 0)
    .map(([id, s]) => ({
      employee_id: id,
      amount: s.amount,
      hours_worked: hours[id] ?? null,
      role: byId.get(id)?.position ?? null,
      manually_edited: input.manual !== null,
      applied_rule: s.rule,
    }));
  // mcp_save_tip_split refuses items that do not add up to the total. Stop
  // here, so the user does not say yes to a preview that the confirm refuses.
  const itemCents = items.reduce((sum, i) => sum + i.amount, 0);
  if (itemCents !== input.totalCents) {
    const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
    fail(
      'INVALID_ARGUMENTS',
      items.length === 0
        ? `No employee gets a share of the ${usd(input.totalCents)} total of ${input.day}. ` +
            'No tip-eligible employee has hours or is on the saved team. ' +
            'Add employees with set_tip_pool_participants, or use share_method manual.'
        : `The shares add up to ${usd(itemCents)}, not to the total of ${usd(input.totalCents)}.`,
    );
  }
  if (input.status === 'approved' && (items.length === 0 || input.totalCents === 0)) {
    fail('INVALID_ARGUMENTS', 'An approved split needs shares and a total more than $0.');
  }
  // A typed 0 hours of the draft stays as a 0-cent item, also for a manual $0
  // share. With no item, the next preview uses the punch hours again and gives
  // the person a share.
  const zeroHourItems: PlanItem[] = [...(draft && !input.recomputeHours ? draft.hours : [])]
    .filter(([id, h]) => h === 0 && byId.has(id) && !items.some((i) => i.employee_id === id) && !exclude.has(id))
    .map(([id]) => ({
      employee_id: id,
      amount: 0,
      hours_worked: 0,
      role: byId.get(id)?.position ?? null,
      manually_edited: input.manual !== null,
      applied_rule: null,
    }));
  const exclusions = [...exclude].map(([employee_id, x]) => ({ employee_id, reason: x.reason }));
  return {
    split,
    method: pool.method,
    tipSource: pool.tipSource,
    items,
    saveItems: [...items, ...zeroHourItems],
    exclusions,
    view: {
      tz: ctx.tz,
      split_date: input.day,
      existing_split: split ? { id: split.id, status: split.status, total: dollars(split.total_amount as number) } : null,
      total: dollars(input.totalCents),
      share_method: pool.method,
      tip_source: pool.tipSource,
      status: input.status,
      shares: items.map((i) => ({
        employee: nameOf(i.employee_id),
        hours: i.hours_worked,
        amount: dollars(i.amount),
        ...(i.applied_rule ? { applied_rule: i.applied_rule } : {}),
      })),
      excluded: [...exclude].map(([id, x]) => ({
        employee: nameOf(id),
        hours: hours[id] ?? 0,
        reason: x.reason,
        ...(x.fromDraft ? { from_draft: true } : {}),
      })),
      ...(draft
        ? {
            draft_hours_kept: draftHoursKept,
            put_back: putBack,
            stored_exclusions_dropped: droppedStored,
          }
        : {}),
      ...(notes.length > 0 ? { notes } : {}),
    },
  };
}

const SPLIT_KEY = (day: string) => `split:${day}`;

/**
 * The fingerprint of the split of the day. The token row reuses the fields of
 * PreviewFingerprint with other contents:
 *   updated_at   the stamp of the split, or 'none' for a new split
 *   shifts_hash  the id of the split, or 'none' (not a shift hash)
 *   claims_hash  the hash of the planned items and exclusions (not a claims hash)
 */
function splitFingerprint(split: Row | null): { id: string; stamp: string } {
  return split ? { id: String(split.id), stamp: rowStamp(split) } : { id: 'none', stamp: 'none' };
}

async function allocateTips(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const input = readAllocate(args);
  const normalized = {
    split_date: input.day,
    total: input.totalCents,
    method: input.method,
    amounts: input.manual ? [...input.manual].sort(([a], [b]) => a.localeCompare(b)) : null,
    exclude: [...input.exclude].sort(([a], [b]) => a.localeCompare(b)),
    put_back: input.putBack,
    recompute_hours: input.recomputeHours,
    status: input.status,
    tip_source: input.tipSource,
    notes: input.notes,
  };
  // Sort by employee id for the hash only: a new read order of the same plan
  // is not a change. The allocation and the saved rows keep their order.
  const byEmployee = <T extends { employee_id: string }>(rows: T[]) =>
    [...rows].sort((a, b) => a.employee_id.localeCompare(b.employee_id));
  const planHash = (plan: Plan) =>
    canonicalArgsHash({
      method: plan.method,
      tip_source: plan.tipSource,
      items: byEmployee(plan.saveItems),
      exclusions: byEmployee(plan.exclusions),
    });

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'allocate_tips',
    normalizedArgs: normalized,
    tokenIds: [SPLIT_KEY(input.day)],
    preview: async () => {
      const plan = await planAllocation(ctx, input);
      const fp = splitFingerprint(plan.split);
      return {
        // New hours, a new team, or new pool settings after the preview
        // change the plan hash and give STALE_PREVIEW.
        rows: [{ id: SPLIT_KEY(input.day), updated_at: fp.stamp, shifts_hash: fp.id, claims_hash: await planHash(plan) }],
        data: plan.view,
      };
    },
    confirm: async (rows) => {
      const plan = await planAllocation(ctx, input);
      const row = rows[0];
      const fp = splitFingerprint(plan.split);
      const fresh =
        row.shifts_hash === fp.id &&
        (fp.stamp === 'none' ? row.updated_at === 'none' : sameInstant(row.updated_at, fp.stamp)) &&
        row.claims_hash === (await planHash(plan));
      if (!fresh) fail('STALE_PREVIEW', 'The split, the hours, the team, or the pool settings changed after the preview. Run the preview again.');
      const res = await ctx.supabase.rpc('mcp_save_tip_split', {
        p_restaurant_id: ctx.restaurantId,
        p_split_date: input.day,
        p_expected_split_id: plan.split ? plan.split.id : null,
        p_expected_updated_at: plan.split ? row.updated_at : null,
        p_total_amount: input.totalCents,
        p_share_method: plan.method,
        p_tip_source: plan.tipSource,
        p_notes: input.notes,
        p_status: input.status,
        p_items: plan.saveItems,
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
  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'reopen_tip_split',
    normalizedArgs: { split_id: splitId },
    tokenIds: [splitId],
    preview: async () => {
      const split = await loadSplit(ctx, splitId);
      requireApproved(split);
      return {
        rows: [{ id: splitId, updated_at: rowStamp(split) }],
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
