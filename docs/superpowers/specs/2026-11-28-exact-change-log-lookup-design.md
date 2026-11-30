# Exact change-log lookup for published-shift notifications

Date: 2026-11-28
Parent design: `docs/superpowers/specs/2026-11-28-mcp-shift-writes-design.md`, section 8.
Note: that parent file and the TLA+ model
`specs/tla/mcp-shift-writes/McpShiftWrites.tla` (config
`McpShiftWrites_LatestLog.cfg`) are not in this branch. This note gives the
part of section 8 that this fix needs.

## 1. Problem

After a guarded write, `notifyShiftChange` finds the change-log row with a
time window. The old query was:

```ts
.eq('shift_id', shiftId).eq('changed_by', user.id)
.gte('changed_at', startedAt).order('changed_at', { ascending: false }).limit(1)
```

The same user can write to the same shift a second time before this lookup
runs (another tab, the MCP connector). The lookup then picks the row of the
second write. `notify-shift-changed` claims `notified_at` on that row. The
first change gets no notification.

## 2. Facts about the existing schema

- `log_shift_change()` runs as an `AFTER UPDATE OR DELETE` trigger on
  `shifts` (`supabase/migrations/20251123000000_schedule_publishing.sql:166-167`).
- The trigger does not set `changed_at`. The column default is `NOW()`
  (`supabase/migrations/20251123000000_schedule_publishing.sql:30`).
- A regular update writes `change_type = 'updated'`
  (`supabase/migrations/20251123000000_schedule_publishing.sql:151`).
- A delete writes `change_type = 'deleted'` and
  `before_data = row_to_json(OLD)`
  (`supabase/migrations/20251123000000_schedule_publishing.sql:100-114`).
- The `BEFORE UPDATE` trigger sets `NEW.updated_at = NOW()`
  (`supabase/migrations/20251114100000_create_scheduling_tables.sql:262-268`,
  `:276`).
- `NOW()` is the transaction start time. Thus, for one UPDATE,
  `schedule_change_logs.changed_at = shifts.updated_at`.
- For one DELETE, `before_data.updated_at` is the `updated_at` of the row
  before the delete. `DELETE ... RETURNING` gives the same value.

## 3. Design

A new type `ChangeLogKey` (`src/lib/scheduling/changeLogKey.ts`) holds the
exact key of one change-log row:

- `{ changeType: 'updated', updatedAt }`: the lookup filters
  `change_type = 'updated'` and `changed_at = updatedAt`.
- `{ changeType: 'deleted', priorUpdatedAt }`: the lookup filters
  `change_type = 'deleted'` and `before_data->>updated_at = priorUpdatedAt`.

Both lookups also keep the `shift_id` and `changed_by` filters.

A guarded `run` resolves with `{ changeLogKey }`. `notifyAfterDeferredCommit`
also accepts `changeLogKey`. The value has three forms (`ChangeLogKeyResult`):

| Value | Meaning | Guard action |
|---|---|---|
| a `ChangeLogKey` | The write changed one row. | Exact lookup. |
| `null` | The write changed no row (another tab deleted the shift first). | Skip the lookup and the notify call. |
| `undefined` | The path cannot give a key (series RPCs). | Time-window fallback. |

`null` is necessary. Without it, a zero-row write uses the fallback, and the
fallback finds the row of the other write.

The mutation hooks return the key:

| Write | Source of the key |
|---|---|
| `useUpdateShift` | The returned `Shift.updated_at` (`select().single()`). |
| `useDeleteShift` | `.select('id, updated_at')` on the DELETE. |
| `useUpdateShiftSeries`, scope `this` | `updated_at` of the returned row. |
| `useDeleteShiftSeries`, scope `this` | `.select('id, updated_at')` on the DELETE. |
| `useValidatedShiftMutations` update paths | `UpdateTimeOutcome.changeLogKey`. |

`UpdateTimeOutcome` carries `changeLogKey`, so the components pass the key
through and do not build it. `forceUpdateTime` now returns
`UpdateTimeOutcome`, not `boolean`, so that it can carry the key.

## 4. Decided trade-offs

- **Series RPC paths keep the time-window fallback.** `update_shift_series`
  and `delete_shift_series` return counts only. They give no key, so the
  guard uses the old query for them. The race stays open on these paths. To
  close it, the RPCs must return the anchor row `updated_at`. That is a
  migration and is out of scope here.
- **Text match on `before_data->>updated_at`.** The match compares JSON text,
  not `timestamptz`. Both strings come from the same PostgREST request
  session, so they use the same format. A session with a different
  `TimeZone` could write a different text form. The result is then "no row",
  and the guard shows the "notification not sent" toast. It never notifies
  the wrong row.
- **No match means no notification.** If the exact key finds no row, the
  guard does not fall back to the time window. A fallback would bring back
  the race.

## 5. Tests

- `tests/unit/usePublishedShiftGuard.test.tsx`: an in-memory change-log
  table holds the row of this write and the row of a later write. The exact
  key picks this write for an update, for a delete, and for
  `notifyAfterDeferredCommit`. A separate test shows that the fallback picks
  the later write.
- `tests/unit/useShiftsSingleMutations.test.ts`,
  `tests/unit/useShiftsSeries.test.ts`,
  `tests/unit/useValidatedShiftMutations.test.tsx`: the hooks return the key.
