/**
 * An in-memory fake of the Supabase client for the web-only MCP tool tests.
 * It applies select filters (eq, neq, in, gt, gte, lt, lte, is), order,
 * range, and limit to rows. neq drops a NULL row and maybeSingle with 2 or
 * more rows gives PGRST116, as PostgREST does. It records every read, every write, every RPC,
 * and every function call. An RPC answers from `rpc` handlers; the default
 * `user_has_capability` answers from `caps`.
 */
import { vi } from 'vitest';

export type Row = Record<string, unknown>;
type RpcAnswer = { data: unknown; error: { code?: string; message: string } | null };
type Filter = [op: string, column: string, value: unknown];

export interface FakeOptions {
  tables?: Record<string, Row[]>;
  caps?: Record<string, boolean>;
  rpc?: Record<string, (args: Row) => RpcAnswer | Promise<RpcAnswer>>;
  userId?: string | null;
  /** An error that a read of the table gives. */
  readErrors?: Record<string, { code?: string; message: string }>;
  /** An error that a write (insert, update, delete) of the table gives. */
  writeErrors?: Record<string, { code?: string; message: string }>;
  /** The answer of `functions.invoke`. Default: `{ data: { ok: true }, error: null }`. */
  invoke?: (name: string, body: unknown) => RpcAnswer | Promise<RpcAnswer>;
  /**
   * When true, an update changes the matched rows and gives them back, as
   * `.update().select()` does. Default false: an update gives no rows.
   */
  applyUpdates?: boolean;
  /**
   * The PostgREST max_rows cap. A read gives at most this many rows, also
   * with a larger limit(). Default: no cap.
   */
  maxRows?: number;
}

export interface Recorded {
  reads: { table: string; columns: string; filters: Filter[] }[];
  writes: { table: string; kind: 'insert' | 'update' | 'delete'; values: unknown; filters: Filter[] }[];
  rpcs: { name: string; args: Row }[];
  invokes: { name: string; body: unknown }[];
}

const DAYISH = /^\d{4}-\d{2}-\d{2}/;

/** Compares two values. Two timestamps compare as instants, two dates as text. */
function compare(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  if (DAYISH.test(x) && DAYISH.test(y) && (x.length > 10 || y.length > 10)) return Date.parse(x) - Date.parse(y);
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

/** One `col.op.value` term of a PostgREST `or` filter. A value can be in double quotes. */
function parseTerm(term: string): Filter {
  const [column, op, ...rest] = term.split('.');
  let value = rest.join('.');
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(["\\])/g, '$1');
  return [op, column, value];
}

/** Splits on the commas that are outside parentheses and quotes. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== '\\') quoted = !quoted;
    else if (!quoted && c === '(') depth++;
    else if (!quoted && c === ')') depth--;
    else if (!quoted && depth === 0 && c === ',') {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * A PostgREST `or` filter as groups: the row matches when every filter of
 * one group matches. It reads `col.op.value` and `and(term,term)`, as
 * keysetAfterFilter writes them.
 */
function parseOr(text: string): Filter[][] {
  return splitTop(text).map((part) =>
    part.startsWith('and(') ? splitTop(part.slice(4, -1)).map(parseTerm) : [parseTerm(part)],
  );
}

function matches(row: Row, [op, column, value]: Filter): boolean {
  const v = row[column];
  switch (op) {
    case 'or':
      return (value as Filter[][]).some((group) => group.every((f) => matches(row, f)));
    case 'eq':
      return v !== undefined && v !== null && compare(v, value) === 0;
    case 'neq':
      // SQL: NULL <> x is not true, so PostgREST drops a NULL row.
      return v !== null && v !== undefined && compare(v, value) !== 0;
    case 'in':
      return (value as unknown[]).some((x) => v !== undefined && v !== null && compare(v, x) === 0);
    case 'gt':
      return v !== undefined && v !== null && compare(v, value) > 0;
    case 'gte':
      return v !== undefined && v !== null && compare(v, value) >= 0;
    case 'lt':
      return v !== undefined && v !== null && compare(v, value) < 0;
    case 'lte':
      return v !== undefined && v !== null && compare(v, value) <= 0;
    case 'is':
      return value === null ? v === null || v === undefined : v === value;
    default:
      return true;
  }
}

export function makeFakeSupabase(options: FakeOptions = {}) {
  const tables: Record<string, Row[]> = structuredClone(options.tables ?? {});
  const caps = options.caps ?? {};
  const recorded: Recorded = { reads: [], writes: [], rpcs: [], invokes: [] };

  const from = vi.fn((table: string) => {
    const filters: Filter[] = [];
    const orders: [string, boolean][] = [];
    let columns = '';
    let kind: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let values: unknown = null;
    let window: [number, number] | null = null;
    let single: 'none' | 'maybe' | 'one' = 'none';

    const run = (): RpcAnswer => {
      if (kind === 'select') {
        recorded.reads.push({ table, columns, filters: [...filters] });
        const error = options.readErrors?.[table];
        if (error) return { data: null, error };
        let rows = (tables[table] ?? []).filter((r) => filters.every((f) => matches(r, f)));
        for (const [col, asc] of [...orders].reverse()) {
          rows = [...rows].sort((a, b) => (asc ? 1 : -1) * compare(a[col], b[col]));
        }
        if (window) rows = rows.slice(window[0], window[1] + 1);
        if (options.maxRows !== undefined) rows = rows.slice(0, options.maxRows);
        if (single !== 'none') {
          if (single === 'one' && rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'not one row' } };
          if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
          return { data: rows[0] ? structuredClone(rows[0]) : null, error: null };
        }
        return { data: structuredClone(rows), error: null };
      }
      recorded.writes.push({ table, kind, values, filters: [...filters] });
      const writeError = options.writeErrors?.[table];
      if (writeError) return { data: null, error: writeError };
      if (kind === 'update' && options.applyUpdates) {
        const hit = (tables[table] ?? []).filter((r) => filters.every((f) => matches(r, f)));
        for (const r of hit) Object.assign(r, values as Row);
        return { data: structuredClone(hit), error: null };
      }
      return { data: [], error: null };
    };

    const chain: Record<string, unknown> = {
      select: (c?: string) => ((columns = c ?? '*'), chain),
      insert: (v: unknown) => ((kind = 'insert'), (values = v), chain),
      update: (v: unknown) => ((kind = 'update'), (values = v), chain),
      delete: () => ((kind = 'delete'), chain),
      eq: (c: string, v: unknown) => (filters.push(['eq', c, v]), chain),
      neq: (c: string, v: unknown) => (filters.push(['neq', c, v]), chain),
      in: (c: string, v: unknown[]) => (filters.push(['in', c, v]), chain),
      gt: (c: string, v: unknown) => (filters.push(['gt', c, v]), chain),
      gte: (c: string, v: unknown) => (filters.push(['gte', c, v]), chain),
      lt: (c: string, v: unknown) => (filters.push(['lt', c, v]), chain),
      lte: (c: string, v: unknown) => (filters.push(['lte', c, v]), chain),
      is: (c: string, v: unknown) => (filters.push(['is', c, v]), chain),
      or: (text: string) => (filters.push(['or', '', parseOr(text)]), chain),
      order: (c: string, o?: { ascending?: boolean }) => (orders.push([c, o?.ascending !== false]), chain),
      limit: (n: number) => ((window = [0, n - 1]), chain),
      range: (a: number, b: number) => ((window = [a, b]), chain),
      maybeSingle: () => ((single = 'maybe'), chain),
      single: () => ((single = 'one'), chain),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return chain;
  });

  const rpc = vi.fn(async (name: string, args: Row) => {
    recorded.rpcs.push({ name, args });
    const handler = options.rpc?.[name];
    if (handler) return handler(args);
    if (name === 'user_has_capability') return { data: caps[String(args.p_capability)] === true, error: null };
    return { data: [], error: null };
  });

  const supabase = {
    from,
    rpc,
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: options.userId === null ? null : { id: options.userId ?? 'user-1' } },
        error: null,
      })),
    },
    functions: {
      invoke: vi.fn(async (name: string, opts: { body: unknown }) => {
        recorded.invokes.push({ name, body: opts.body });
        if (options.invoke) return options.invoke(name, opts.body);
        return { data: { ok: true }, error: null };
      }),
    },
  };
  return { supabase, tables, recorded };
}
