/**
 * Unit tests: usePublishedShiftGuard — the single per-page guard that
 * decides, off a fresh read (never the React Query cache), whether a shift
 * change needs the "This shift is published" confirm dialog.
 * Design: docs/superpowers/specs/2026-08-15-quiet-publish-live-edit-design.md
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { usePublishedShiftGuard } from '@/hooks/usePublishedShiftGuard';
import type { GuardShiftChangeOptions } from '@/hooks/usePublishedShiftGuard';
import type { ChangeLogKey } from '@/lib/scheduling/changeLogKey';

const mockSingle = vi.fn();
const mockEq = vi.fn();
const mockSelect = vi.fn();
const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }) },
}));
const mockToast = vi.fn();
const mockInvokeScheduleNotification = vi.hoisted(() => vi.fn());

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

vi.mock('@/hooks/useSchedulePublish', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useSchedulePublish')>(
    '@/hooks/useSchedulePublish'
  );
  return {
    ...actual,
    invokeScheduleNotification: mockInvokeScheduleNotification,
  };
});

function setupChain(resolvedValue: { data: unknown; error: unknown }) {
  mockSingle.mockResolvedValue(resolvedValue);
  // Chains twice — `.eq('id', ...).eq('restaurant_id', ...).single()` — so
  // `eq` must keep returning an object that still offers both `eq` and
  // `single`, not just `single`.
  mockEq.mockReturnValue({ eq: mockEq, single: mockSingle });
  mockSelect.mockReturnValue({ eq: mockEq });
  mockSupabase.from.mockReturnValue({ select: mockSelect });
}

/**
 * Sets up two distinct `from()` targets: the `shifts` fresh-read (as
 * `setupChain` does) and the `schedule_change_logs` lookup the notify step
 * runs after a confirmed change. The lookup chain records every `eq`/`gte`
 * call so tests can assert the scoped filter.
 */
function setupChainWithChangeLog(
  shiftsResolvedValue: { data: unknown; error: unknown },
  changeLogRows: Array<{ id: string }>
) {
  const logEq = vi.fn();
  const logGte = vi.fn();
  const logOrder = vi.fn();
  const logLimit = vi.fn().mockResolvedValue({ data: changeLogRows, error: null });
  const logSelect = vi.fn();

  logOrder.mockReturnValue({ limit: logLimit });
  logGte.mockReturnValue({ order: logOrder });
  logEq.mockImplementation(() => ({ eq: logEq, gte: logGte }));
  logSelect.mockReturnValue({ eq: logEq });

  mockSingle.mockResolvedValue(shiftsResolvedValue);
  mockEq.mockReturnValue({ eq: mockEq, single: mockSingle });
  mockSelect.mockReturnValue({ eq: mockEq });

  mockSupabase.from.mockImplementation((table: string) => {
    if (table === 'schedule_change_logs') return { select: logSelect };
    return { select: mockSelect };
  });

  mockSupabase.auth.getUser.mockResolvedValue({
    data: { user: { id: 'manager-1' } },
    error: null,
  });

  return { logEq, logGte, logOrder, logLimit, logSelect };
}

/** Mocks the series count query: `select(..., {head:true})` ending in an awaited chain. */
function setupSeriesCountChain(count: number) {
  const chain: Record<string, unknown> = {};
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.or = vi.fn().mockReturnValue(chain);
  chain.gte = vi.fn().mockReturnValue(chain);
  chain.then = (resolve: (value: { count: number; error: null }) => void) =>
    resolve({ count, error: null });
  const seriesSelect = vi.fn().mockReturnValue(chain);
  mockSupabase.from.mockReturnValue({ select: seriesSelect });
  return { chain, seriesSelect };
}

function TestHarness({
  run,
  shiftId = 'shift-1',
  series,
}: {
  run: GuardShiftChangeOptions['run'];
  shiftId?: string;
  series?: { parentId: string; scope: 'following' | 'all'; fromTime?: string };
}) {
  const { guardShiftChange, dialog } = usePublishedShiftGuard();
  return (
    <>
      <button
        onClick={() =>
          guardShiftChange({
            shiftId,
            restaurantId: 'rest-1',
            employeeName: 'Alex Rivera',
            run,
            series,
          })
        }
      >
        Trigger
      </button>
      {dialog}
    </>
  );
}

describe('usePublishedShiftGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs directly when the fresh read says the shift is not locked', async () => {
    setupChain({ data: { locked: false, employee_id: 'emp-1' }, error: null });
    const run = vi.fn();
    render(<TestHarness run={run} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({ allowPublished: false, notify: false })
    );
    expect(mockSupabase.from).toHaveBeenCalledWith('shifts');
    expect(mockEq).toHaveBeenCalledWith('id', 'shift-1');
    expect(mockEq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(screen.queryByText('This shift is published')).not.toBeInTheDocument();
  });

  it('opens the dialog when any shift in the series scope is locked', async () => {
    // The anchor itself is not read: the series count query decides.
    const { chain } = setupSeriesCountChain(2);
    const run = vi.fn();
    render(
      <TestHarness
        run={run}
        series={{ parentId: 'parent-1', scope: 'following', fromTime: '2026-08-12T00:00:00Z' }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));

    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    expect(run).not.toHaveBeenCalled();
    expect(chain.or).toHaveBeenCalledWith('id.eq.parent-1,recurrence_parent_id.eq.parent-1');
    expect(chain.gte).toHaveBeenCalledWith('start_time', '2026-08-12T00:00:00Z');
  });

  it('runs directly when no shift in the series scope is locked', async () => {
    setupSeriesCountChain(0);
    const run = vi.fn();
    render(<TestHarness run={run} series={{ parentId: 'parent-1', scope: 'all' }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({ allowPublished: false, notify: false })
    );
    expect(screen.queryByText('This shift is published')).not.toBeInTheDocument();
  });

  it('opens the dialog and defers the run when the fresh read says locked', async () => {
    setupChain({ data: { locked: true, employee_id: 'emp-1' }, error: null });
    const run = vi.fn();
    render(<TestHarness run={run} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));

    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('runs with allowPublished: true after the manager confirms', async () => {
    setupChain({ data: { locked: true, employee_id: 'emp-1' }, error: null });
    const run = vi.fn();
    render(<TestHarness run={run} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({ allowPublished: true, notify: true })
    );
  });

  it('does not run when the manager cancels', async () => {
    setupChain({ data: { locked: true, employee_id: 'emp-1' }, error: null });
    const run = vi.fn();
    render(<TestHarness run={run} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByText('This shift is published')).not.toBeInTheDocument()
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('looks up the change log scoped to shift, actor, and time, then notifies', async () => {
    const { logEq, logGte } = setupChainWithChangeLog(
      { data: { locked: true, employee_id: 'emp-1' }, error: null },
      [{ id: 'log-1' }]
    );
    mockInvokeScheduleNotification.mockResolvedValue({ status: 'sent', sent: 1 });
    const run = vi.fn();
    render(<TestHarness run={run} shiftId="shift-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    // The notify checkbox stays checked by default.
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

    await waitFor(() =>
      expect(mockInvokeScheduleNotification).toHaveBeenCalledWith('notify-shift-changed', {
        changeLogId: 'log-1',
      })
    );
    expect(logEq).toHaveBeenCalledWith('shift_id', 'shift-1');
    expect(logEq).toHaveBeenCalledWith('changed_by', 'manager-1');
    expect(logGte).toHaveBeenCalledWith('changed_at', expect.any(String));
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Shift updated' })
    );
  });

  it('reports a destructive toast, not an unhandled rejection, when the notify lookup throws', async () => {
    setupChainWithChangeLog(
      { data: { locked: true, employee_id: 'emp-1' }, error: null },
      [{ id: 'log-1' }]
    );
    // The commit (`run`) already succeeded by this point — only the
    // post-commit notify lookup fails here.
    mockSupabase.auth.getUser.mockRejectedValue(new Error('network down'));
    const run = vi.fn();
    render(<TestHarness run={run} shiftId="shift-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({ allowPublished: true, notify: true })
    );
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Shift updated — could not notify',
          variant: 'destructive',
        })
      )
    );
    expect(mockInvokeScheduleNotification).not.toHaveBeenCalled();
  });

  it('skips the lookup and the notify call when the checkbox is unchecked', async () => {
    setupChainWithChangeLog(
      { data: { locked: true, employee_id: 'emp-1' }, error: null },
      [{ id: 'log-1' }]
    );
    const run = vi.fn();
    render(<TestHarness run={run} shiftId="shift-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    fireEvent.click(
      screen.getByLabelText('Notify Alex Rivera about this change')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith({ allowPublished: true, notify: false })
    );
    expect(mockInvokeScheduleNotification).not.toHaveBeenCalled();
    expect(mockSupabase.from).not.toHaveBeenCalledWith('schedule_change_logs');
  });
});

/**
 * In-memory `schedule_change_logs`. The fake query builder applies each
 * `eq`/`gte`/`order`/`limit` call to the rows, so a test shows WHICH row a
 * lookup picks, not only which filters it sends.
 */
type LogRow = {
  id: string;
  shift_id: string;
  changed_by: string;
  change_type: string;
  changed_at: string;
  before_data: Record<string, unknown> | null;
};

function readColumn(row: LogRow, column: string): unknown {
  const json = /^(\w+)->>(\w+)$/.exec(column);
  if (json) {
    const parent = row[json[1] as keyof LogRow] as Record<string, unknown> | null;
    return parent?.[json[2]] ?? null;
  }
  return row[column as keyof LogRow];
}

function setupChangeLogTable(rows: LogRow[]) {
  const calls: Array<[string, ...unknown[]]> = [];

  function builder(current: LogRow[]): Record<string, unknown> {
    return {
      eq: (column: string, value: unknown) => {
        calls.push(['eq', column, value]);
        return builder(current.filter((r) => readColumn(r, column) === value));
      },
      gte: (column: string, value: string) => {
        calls.push(['gte', column, value]);
        return builder(current.filter((r) => String(readColumn(r, column)) >= value));
      },
      order: (column: string, opts: { ascending: boolean }) => {
        calls.push(['order', column, opts]);
        const sorted = [...current].sort((a, b) =>
          String(readColumn(a, column)).localeCompare(String(readColumn(b, column)))
        );
        return builder(opts.ascending ? sorted : sorted.reverse());
      },
      limit: (n: number) => {
        calls.push(['limit', n]);
        return builder(current.slice(0, n));
      },
      then: (resolve: (value: { data: Array<{ id: string }>; error: null }) => void) =>
        resolve({ data: current.map((r) => ({ id: r.id })), error: null }),
    };
  }

  mockSingle.mockResolvedValue({ data: { locked: true, employee_id: 'emp-1' }, error: null });
  mockEq.mockReturnValue({ eq: mockEq, single: mockSingle });
  mockSelect.mockReturnValue({ eq: mockEq });
  mockSupabase.from.mockImplementation((table: string) => {
    if (table === 'schedule_change_logs') return { select: () => builder(rows) };
    return { select: mockSelect };
  });
  mockSupabase.auth.getUser.mockResolvedValue({
    data: { user: { id: 'manager-1' } },
    error: null,
  });
  return { calls };
}

// This write: the UPDATE ran at T1, so `shifts.updated_at` and the log's
// `changed_at` are both T1 (one transaction, one NOW()).
const T1 = '2026-11-28T10:00:00.111111+00:00';
// A second write to the same shift by the same user (another tab, the MCP
// connector). It commits at T2, after T1 and before the guard's lookup.
const T2 = '2026-11-28T10:00:00.222222+00:00';
// `updated_at` of the shift before this write.
const T0 = '2026-11-28T09:00:00.000000+00:00';

function logRow(overrides: Partial<LogRow>): LogRow {
  return {
    id: 'log-x',
    shift_id: 'shift-1',
    changed_by: 'manager-1',
    change_type: 'updated',
    changed_at: T1,
    before_data: null,
    ...overrides,
  };
}

async function confirmGuardedChange(run: GuardShiftChangeOptions['run']) {
  render(<TestHarness run={run} shiftId="shift-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
  await waitFor(() =>
    expect(screen.getByText('This shift is published')).toBeInTheDocument()
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
  await waitFor(() => expect(mockInvokeScheduleNotification).toHaveBeenCalled());
}

describe('usePublishedShiftGuard — exact change-log key', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvokeScheduleNotification.mockResolvedValue({ status: 'sent', sent: 1 });
  });

  it('notifies the row of this update when a later write by the same user also logged a row', async () => {
    const { calls } = setupChangeLogTable([
      logRow({ id: 'log-this-write', changed_at: T1 }),
      logRow({ id: 'log-later-write', changed_at: T2 }),
    ]);
    const key: ChangeLogKey = { changeType: 'updated', updatedAt: T1 };

    await confirmGuardedChange(async () => ({ changeLogKey: key }));

    expect(mockInvokeScheduleNotification).toHaveBeenCalledTimes(1);
    expect(mockInvokeScheduleNotification).toHaveBeenCalledWith('notify-shift-changed', {
      changeLogId: 'log-this-write',
    });
    expect(calls).toEqual([
      ['eq', 'shift_id', 'shift-1'],
      ['eq', 'changed_by', 'manager-1'],
      ['eq', 'change_type', 'updated'],
      ['eq', 'changed_at', T1],
      ['limit', 1],
    ]);
    // No time window: the exact key replaces it.
    expect(calls.some(([op]) => op === 'gte' || op === 'order')).toBe(false);
  });

  it('notifies the row of this delete by its before_data.updated_at', async () => {
    const { calls } = setupChangeLogTable([
      // A later update by the same user lands before the delete (same window).
      logRow({ id: 'log-other-update', change_type: 'updated', changed_at: T1 }),
      logRow({
        id: 'log-this-delete',
        change_type: 'deleted',
        changed_at: T2,
        before_data: { id: 'shift-1', updated_at: T1 },
      }),
      // An older delete log for the same shift id with a different snapshot.
      logRow({
        id: 'log-old-delete',
        change_type: 'deleted',
        changed_at: T0,
        before_data: { id: 'shift-1', updated_at: T0 },
      }),
    ]);

    await confirmGuardedChange(async () => ({
      changeLogKey: { changeType: 'deleted', priorUpdatedAt: T1 },
    }));

    expect(mockInvokeScheduleNotification).toHaveBeenCalledWith('notify-shift-changed', {
      changeLogId: 'log-this-delete',
    });
    expect(calls).toEqual([
      ['eq', 'shift_id', 'shift-1'],
      ['eq', 'changed_by', 'manager-1'],
      ['eq', 'change_type', 'deleted'],
      ['eq', 'before_data->>updated_at', T1],
      ['limit', 1],
    ]);
  });

  it('shows the race: the time-window fallback (no key) picks the later write', async () => {
    // The fallback filters on `changed_at >= startedAt`, and `startedAt` is
    // the real clock. Both writes must land after it.
    setupChangeLogTable([
      logRow({ id: 'log-this-write', changed_at: '2999-01-01T00:00:00.111111+00:00' }),
      logRow({ id: 'log-later-write', changed_at: '2999-01-01T00:00:00.222222+00:00' }),
    ]);

    // `run` returns no key, as the series RPC paths do.
    await confirmGuardedChange(async () => undefined);

    // This is the defect the key fixes. The test pins the fallback so a
    // reader sees why every single-row write must return a key.
    expect(mockInvokeScheduleNotification).toHaveBeenCalledWith('notify-shift-changed', {
      changeLogId: 'log-later-write',
    });
  });

  it('shows the "notification not sent" toast when no row matches the exact key', async () => {
    setupChangeLogTable([logRow({ id: 'log-later-write', changed_at: T2 })]);

    render(
      <TestHarness
        run={async () => ({ changeLogKey: { changeType: 'updated', updatedAt: T1 } })}
        shiftId="shift-1"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Shift updated — notification not sent' })
      )
    );
    expect(mockInvokeScheduleNotification).not.toHaveBeenCalled();
  });

  it('skips the lookup and the notify call when the write changed no row (null key)', async () => {
    // Another tab deleted the shift first. This delete removed 0 rows, so the
    // newest row since `startedAt` belongs to the other write.
    setupChangeLogTable([
      logRow({
        id: 'log-other-tab-delete',
        change_type: 'deleted',
        changed_at: '2999-01-01T00:00:00.111111+00:00',
        before_data: { id: 'shift-1', updated_at: T1 },
      }),
    ]);
    const run = vi.fn().mockResolvedValue({ changeLogKey: null });
    render(<TestHarness run={run} shiftId="shift-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger' }));
    await waitFor(() =>
      expect(screen.getByText('This shift is published')).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

    await waitFor(() =>
      expect(screen.queryByText('This shift is published')).not.toBeInTheDocument()
    );
    expect(run).toHaveBeenCalledWith({ allowPublished: true, notify: true });
    expect(mockSupabase.from).not.toHaveBeenCalledWith('schedule_change_logs');
    expect(mockInvokeScheduleNotification).not.toHaveBeenCalled();
  });

  it('uses the exact key in notifyAfterDeferredCommit', async () => {
    const { calls } = setupChangeLogTable([
      logRow({ id: 'log-this-write', changed_at: T1 }),
      logRow({ id: 'log-later-write', changed_at: T2 }),
    ]);

    function DeferredHarness() {
      const { notifyAfterDeferredCommit } = usePublishedShiftGuard();
      return (
        <button
          onClick={() =>
            notifyAfterDeferredCommit({
              shiftId: 'shift-1',
              employeeName: 'Alex Rivera',
              startedAt: T0,
              changeLogKey: { changeType: 'updated', updatedAt: T1 },
            })
          }
        >
          Notify deferred
        </button>
      );
    }
    render(<DeferredHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Notify deferred' }));

    await waitFor(() =>
      expect(mockInvokeScheduleNotification).toHaveBeenCalledWith('notify-shift-changed', {
        changeLogId: 'log-this-write',
      })
    );
    expect(calls).toContainEqual(['eq', 'changed_at', T1]);
  });
});
