/**
 * The journal entry tools of the connector.
 * Design: docs/accounting/packages/05-journal-entries.md, section 3.5.
 *
 * The preview makes the request id and puts it in the preview_token. The SQL
 * function posts one entry for each request id, so a confirm that runs two
 * times posts one entry.
 */
import { resolveCategoryRef } from '../categoryLookup.ts';
import {
  fail,
  isRealDay,
  MAX_TEXT,
  must,
  requireDay,
  runHandler,
  runWriteFlow,
  type ToolResult,
  type WebToolContext,
} from '../mcpWriteFlow.ts';
import { JOURNAL_LIST_DEFAULT, JOURNAL_LIST_MAX, JOURNAL_MAX_LINES } from './journalEntryToolDefs.ts';

type Row = Record<string, unknown>;

interface EntryLine {
  account_id: string;
  account_code: string;
  account_name: string;
  debit: number;
  credit: number;
  note: string | null;
}

const ENTRY_COLUMNS =
  'id, entry_number, entry_date, description, reference_type, total_debit, entry_source, entry_kind, ' +
  'reversed_by_entry_id, reverses_entry_id, created_at, ' +
  'journal_entry_lines(debit_amount, credit_amount, description, account:chart_of_accounts(account_code, account_name))';

/** The tool code of each SQL error of the ledger. */
const LEDGER_ERRORS: Record<string, string> = {
  LG001: 'INVALID_ARGUMENTS',
  LG002: 'PERIOD_CLOSED',
  LG004: 'INVALID_ARGUMENTS',
  LG005: 'DUPLICATE',
  '22023': 'INVALID_ARGUMENTS',
  '42501': 'TOOL_PERMISSION_DENIED',
};

function readText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail('INVALID_ARGUMENTS', `${name} is required.`);
  if (value.trim().length > MAX_TEXT) fail('INVALID_ARGUMENTS', `${name} must be ${MAX_TEXT} characters or fewer.`);
  return value.trim();
}

/** The dollars of one side. A missing side is 0. */
function readAmount(value: unknown, label: string): number {
  if (value === undefined || value === null) return 0;
  const cents = typeof value === 'number' ? Math.round(value * 100) : NaN;
  if (!Number.isSafeInteger(cents) || cents < 0 || Math.abs(cents / 100 - (value as number)) > 1e-9) {
    fail('INVALID_ARGUMENTS', `${label} must be a positive number of dollars with 2 decimals or fewer.`);
  }
  return cents / 100;
}

async function readLines(value: unknown, ctx: WebToolContext): Promise<EntryLine[]> {
  if (!Array.isArray(value) || value.length < 2 || value.length > JOURNAL_MAX_LINES) {
    fail('INVALID_ARGUMENTS', `lines must have 2 to ${JOURNAL_MAX_LINES} lines.`);
  }
  // One lookup for each different account, all at the same time.
  const refs = [...new Set(value.map((item) => (item as Row | null)?.account))];
  const lookups = new Map(await Promise.all(
    refs.map(async (ref) => [ref, await resolveCategoryRef(ctx.supabase, ctx.restaurantId, ref)] as const),
  ));
  const lines: EntryLine[] = [];
  for (const [index, item] of value.entries()) {
    const label = `lines[${index}]`;
    const line = (item ?? {}) as Row;
    const debit = readAmount(line.debit, `${label}.debit`);
    const credit = readAmount(line.credit, `${label}.credit`);
    if (debit > 0 === credit > 0) fail('INVALID_ARGUMENTS', `${label} needs a debit or a credit, not both.`);
    const found = lookups.get(line.account);
    if (!found?.ok) fail('INVALID_ARGUMENTS', `${label}: ${found?.message ?? 'the account is not correct.'}`);
    const { id, account_code, account_name } = found.category;
    const note = line.note === undefined || line.note === null || line.note === '' ? null : readText(line.note, `${label}.note`);
    lines.push({ account_id: id, account_code, account_name, debit, credit, note });
  }
  return lines;
}

async function createJournalEntry(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  const entryDate = requireDay(args, 'entry_date');
  const memo = readText(args.memo, 'memo');
  if (args.auto_reverse !== undefined && typeof args.auto_reverse !== 'boolean') {
    fail('INVALID_ARGUMENTS', 'auto_reverse must be true or false.');
  }
  const autoReverse = args.auto_reverse === true;
  const lines = await readLines(args.lines, ctx);

  const post = async (requestId: string, dryRun: boolean): Promise<Row> => {
    const { data, error } = await ctx.supabase.rpc('create_manual_journal_entry', {
      p_restaurant_id: ctx.restaurantId,
      p_request_id: requestId,
      p_entry_date: entryDate,
      p_memo: memo,
      p_lines: lines.map(({ account_id, debit, credit, note }) => ({ account_id, debit, credit, description: note })),
      p_auto_reverse: autoReverse,
      p_source: 'connector',
      p_dry_run: dryRun,
    });
    if (error) {
      const code = LEDGER_ERRORS[error.code ?? ''];
      if (code) fail(code, error.message);
      throw new Error(`create_manual_journal_entry failed: ${error.message}`);
    }
    return (data ?? {}) as Row;
  };

  return runWriteFlow(ctx, args, ctx.now, {
    tool: 'create_journal_entry',
    normalizedArgs: { entry_date: entryDate, memo, lines, auto_reverse: autoReverse },
    // The token holds a new id, so there is no id to compare.
    tokenIds: null,
    preview: async () => {
      const requestId = crypto.randomUUID();
      const checked = await post(requestId, true);
      return {
        rows: [{ id: requestId, updated_at: 'new' }],
        data: {
          entry_date: entryDate,
          memo,
          total: Math.round(lines.reduce((sum, line) => sum + line.debit, 0) * 100) / 100,
          lines: lines.map(({ account_id: _id, ...line }) => line),
          auto_reversal_date: checked.auto_reversal_date ?? null,
        },
      };
    },
    confirm: async (rows) => {
      if (rows.length !== 1) fail('PREVIEW_MISMATCH', 'The preview_token does not hold a new entry. Run the preview again.');
      const posted = await post(rows[0].id, false);
      return posted.status === 'duplicate'
        ? { ...posted, changed: false, message: 'This preview_token already posted the entry. Nothing changed.' }
        : posted;
    },
  });
}

function entryStatus(entry: Row): string {
  if (entry.reverses_entry_id) return 'reversal';
  return entry.reversed_by_entry_id ? 'reversed' : 'active';
}

function entryView(entry: Row): Row {
  return {
    id: entry.id,
    entry_number: entry.entry_number,
    entry_date: entry.entry_date,
    memo: entry.description,
    type: entry.reference_type,
    source: entry.entry_source,
    status: entryStatus(entry),
    total: Number(entry.total_debit),
    lines: ((entry.journal_entry_lines as Row[] | null) ?? []).map((line) => ({
      ...(line.account as Row | null),
      debit: Number(line.debit_amount),
      credit: Number(line.credit_amount),
      note: line.description ?? null,
    })),
  };
}

async function listJournalEntries(args: Row, ctx: WebToolContext): Promise<ToolResult> {
  for (const key of ['start_date', 'end_date']) {
    if (args[key] !== undefined && !isRealDay(args[key])) fail('INVALID_ARGUMENTS', `${key} must be a real YYYY-MM-DD date.`);
  }
  const limit = args.limit ?? JOURNAL_LIST_DEFAULT;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > JOURNAL_LIST_MAX) {
    fail('INVALID_ARGUMENTS', `limit must be a whole number from 1 to ${JOURNAL_LIST_MAX}.`);
  }
  let query = ctx.supabase.from('journal_entries').select(ENTRY_COLUMNS).eq('restaurant_id', ctx.restaurantId);
  if (args.start_date) query = query.gte('entry_date', args.start_date);
  if (args.end_date) query = query.lte('entry_date', args.end_date);
  if (typeof args.type === 'string' && args.type.trim()) query = query.eq('reference_type', args.type.trim());
  // One extra row shows that more rows exist.
  const rows = must<Row[]>(
    await query
      .order('entry_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1),
    'the journal entries',
  ) ?? [];
  return { ok: true, data: { has_more: rows.length > limit, entries: rows.slice(0, limit).map(entryView) } };
}

/** The entry of the journal tools. The dispatcher checks the capability gate first. */
export function runJournalEntryTool(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    if (name === 'list_journal_entries') return listJournalEntries(args, ctx);
    if (name === 'create_journal_entry') return createJournalEntry(args, ctx);
    return fail('INVALID_ARGUMENTS', `${name} is not a journal entry tool.`);
  });
}
