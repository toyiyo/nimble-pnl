/**
 * The exact key of the `schedule_change_logs` row that one shift write
 * creates. The guard uses it to find that row, and only that row, before it
 * calls `notify-shift-changed`.
 *
 * Why the key is exact: the AFTER trigger `log_shift_change()` inserts the
 * row with `changed_at` at its default `NOW()`
 * (supabase/migrations/20251123000000_schedule_publishing.sql:30, :166-167),
 * in the same transaction as `update_scheduling_updated_at()`, which sets
 * `shifts.updated_at = NOW()`
 * (supabase/migrations/20251114100000_create_scheduling_tables.sql:262).
 * `NOW()` is the transaction start time, so the two values are equal.
 *
 * - `updated`: `changed_at` equals the `updated_at` that the UPDATE returns.
 * - `deleted`: the DELETE log stores the old row in `before_data`. Its
 *   `updated_at` equals the `updated_at` that the DELETE ... RETURNING gives.
 *
 * A time-window lookup ("the newest row since `startedAt`") is not exact. A
 * second write by the same user (another tab, the MCP connector) can land
 * before the lookup, and the lookup then picks the wrong row.
 * Design: docs/superpowers/specs/2026-11-28-mcp-shift-writes-design.md §8.
 */
export type ChangeLogKey =
  | { changeType: 'updated'; updatedAt: string }
  | { changeType: 'deleted'; priorUpdatedAt: string };

/** Key for an UPDATE. Returns `undefined` when the write gave no `updated_at`. */
export function updatedChangeLogKey(updatedAt: string | null | undefined): ChangeLogKey | undefined {
  return updatedAt ? { changeType: 'updated', updatedAt } : undefined;
}

/** Key for a DELETE. Returns `undefined` when the write gave no `updated_at`. */
export function deletedChangeLogKey(priorUpdatedAt: string | null | undefined): ChangeLogKey | undefined {
  return priorUpdatedAt ? { changeType: 'deleted', priorUpdatedAt } : undefined;
}
