/**
 * The exact key of the `schedule_change_logs` row that one shift write
 * creates. The guard uses it to find that row, and only that row, before it
 * calls `notify-shift-changed`.
 *
 * Why the key is exact:
 * - The AFTER trigger `log_shift_change()` inserts the change-log row
 *   (supabase/migrations/20251123000000_schedule_publishing.sql:166-167).
 * - `changed_at` takes its default, `NOW()` (same file, line 30).
 * - The BEFORE trigger `update_scheduling_updated_at()` sets
 *   `shifts.updated_at = NOW()`
 *   (supabase/migrations/20251114100000_create_scheduling_tables.sql:262).
 * - Both triggers run in one transaction. `NOW()` is the transaction start
 *   time. Thus the two values are equal.
 *
 * The two forms:
 * - `updated`: `changed_at` equals the `updated_at` that the UPDATE returns.
 * - `deleted`: the DELETE log stores the old row in `before_data`. Its
 *   `updated_at` equals the `updated_at` that DELETE ... RETURNING gives.
 *
 * A time-window lookup ("the newest row since `startedAt`") is not exact. A
 * second write by the same user (another tab, the MCP connector) can land
 * before the lookup. The lookup then picks the wrong row.
 *
 * Design: docs/superpowers/specs/2026-11-28-exact-change-log-lookup-design.md
 * (section 8 of the mcp-shift-writes design).
 */
export type ChangeLogKey =
  | { changeType: 'updated'; updatedAt: string }
  | { changeType: 'deleted'; priorUpdatedAt: string };

/**
 * What a write gives the guard:
 * - a `ChangeLogKey`: the write changed one row. Find that log row exactly.
 * - `null`: the write changed no row (for example, another tab deleted the
 *   shift first). No log row of this write exists, so do not notify.
 * - `undefined`: the write path cannot give a key (the series RPCs). Use the
 *   time-window fallback.
 */
export type ChangeLogKeyResult = ChangeLogKey | null | undefined;

/** Key for a single-row UPDATE. Returns `null` when no row came back. */
export function updatedChangeLogKey(updatedAt: string | null | undefined): ChangeLogKey | null {
  return updatedAt ? { changeType: 'updated', updatedAt } : null;
}

/** Key for a single-row DELETE. Returns `null` when no row came back. */
export function deletedChangeLogKey(priorUpdatedAt: string | null | undefined): ChangeLogKey | null {
  return priorUpdatedAt ? { changeType: 'deleted', priorUpdatedAt } : null;
}
