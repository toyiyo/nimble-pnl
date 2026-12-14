/**
 * Unit tests: useValidatedShiftMutations — the shared validate→confirm→mutate
 * pipeline hook (design doc: docs/superpowers/specs/2026-07-05-timeline-edit-create-design.md).
 *
 * Mocks `@/hooks/useShifts` mutations (useCreateShift/useUpdateShift/useDeleteShift) and
 * DI's the conflict checker so no network/Supabase call is exercised here — that's covered
 * by useConflictDetection's own tests and shiftMutationPipeline's collectShiftIssues tests.
 */
import React, { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { useValidatedShiftMutations } from '@/hooks/useValidatedShiftMutations';
import { LockedShiftError } from '@/lib/shiftMutationPipeline';
import { ShiftInterval } from '@/lib/shiftInterval';
import type { Shift, ConflictCheck } from '@/types/scheduling';

const mockCreateMutateAsync = vi.hoisted(() => vi.fn());
const mockUpdateMutateAsync = vi.hoisted(() => vi.fn());
const mockDeleteMutate = vi.hoisted(() => vi.fn());
const mockDeleteMutateAsync = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useShifts', () => ({
  useCreateShift: () => ({ mutateAsync: mockCreateMutateAsync }),
  useUpdateShift: () => ({ mutateAsync: mockUpdateMutateAsync }),
  useDeleteShift: () => ({ mutate: mockDeleteMutate, mutateAsync: mockDeleteMutateAsync }),
}));

const NO_CONFLICTS = { conflicts: [] as ConflictCheck[], hasConflicts: false };

function makeShift(overrides: Partial<Shift> = {}): Shift {
  return {
    id: 'shift-1',
    restaurant_id: 'rest-1',
    employee_id: 'emp-1',
    start_time: '2026-01-15T15:00:00.000Z',
    end_time: '2026-01-15T23:00:00.000Z',
    break_duration: 0,
    position: 'server',
    status: 'scheduled',
    is_published: false,
    locked: false,
    source: 'manual',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Wrapper = ({ children }: { children: ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  return Wrapper;
};

/** Fixed, host-TZ-independent zone used by default so fixtures never depend on the test host's clock. */
const DEFAULT_TZ = 'America/Chicago';

/**
 * `tz` takes a 3-state sentinel — `'omit'` leaves it out of the options object
 * entirely — rather than a plain optional param, because a plain default
 * parameter treats an explicit `undefined` argument as "not passed" (JS
 * spec), which would make it impossible to write a test that truly omits `tz`.
 */
function renderPipeline(
  shifts: Shift[] = [],
  checkConflicts = vi.fn().mockResolvedValue(NO_CONFLICTS),
  tz: string | 'omit' = DEFAULT_TZ,
) {
  const Wrapper = createWrapper();
  const options = tz === 'omit' ? { checkConflicts } : { checkConflicts, tz };
  return renderHook(
    () => useValidatedShiftMutations('rest-1', shifts, options),
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateMutateAsync.mockResolvedValue(makeShift());
  mockUpdateMutateAsync.mockResolvedValue(makeShift());
  mockDeleteMutateAsync.mockResolvedValue({ id: 'shift-9', restaurantId: 'rest-1' });
});

describe('useValidatedShiftMutations — create', () => {
  it('validateAndCreate mutates immediately when there are no issues', async () => {
    const checkConflicts = vi.fn().mockResolvedValue(NO_CONFLICTS);
    const { result } = renderPipeline([], checkConflicts);

    const outcome = await result.current.validateAndCreate({
      employeeId: 'emp-2',
      date: '2026-02-01',
      startTime: '09:00',
      endTime: '17:00',
      position: 'server',
    });

    expect(outcome.created).toBe(true);
    expect(mockCreateMutateAsync).toHaveBeenCalledTimes(1);
    expect(result.current.validationResult).toBeNull();
  });

  it('validateAndCreate returns pending issues (does not mutate) when warnings exist', async () => {
    // Existing shift built the same way validateAndCreate builds its own interval
    // (ShiftInterval.create with the options.tz threaded through as of Task 4 —
    // see useValidatedShiftMutations.ts) so the overlap holds regardless of host TZ.
    const existingInterval = ShiftInterval.create('2026-01-15', '09:00', '17:00', DEFAULT_TZ);
    const existing = makeShift({
      start_time: existingInterval.startAt.toISOString(),
      end_time: existingInterval.endAt.toISOString(),
    });
    const { result } = renderPipeline([existing]);

    const outcome = await result.current.validateAndCreate({
      employeeId: 'emp-1',
      date: '2026-01-15',
      startTime: '12:00',
      endTime: '20:00',
      position: 'server',
    });

    expect(outcome.created).toBe(false);
    expect(outcome.pendingWarnings?.some((w) => w.code === 'OVERLAP')).toBe(true);
    expect(mockCreateMutateAsync).not.toHaveBeenCalled();
  });

  it('forceCreate mutates regardless of pending issues', async () => {
    const existingInterval = ShiftInterval.create('2026-01-15', '09:00', '17:00', DEFAULT_TZ);
    const existing = makeShift({
      start_time: existingInterval.startAt.toISOString(),
      end_time: existingInterval.endAt.toISOString(),
    });
    const { result } = renderPipeline([existing]);

    const created = await result.current.forceCreate({
      employeeId: 'emp-1',
      date: '2026-01-15',
      startTime: '12:00',
      endTime: '20:00',
      position: 'server',
    });

    expect(created).toBe(true);
    expect(mockCreateMutateAsync).toHaveBeenCalledTimes(1);
  });
});

describe('useValidatedShiftMutations — options.tz (Task 4)', () => {
  // `tz` is optional on UseValidatedShiftMutationsOptions (ShiftTimelineTab's
  // fromTimestamps-only usage never needs it), but validateAndCreate/forceCreate
  // route through the host-local ShiftInterval.create and must not silently fall
  // back to the browser's zone — that's the exact bug this whole plan exists to fix.
  it('validateAndCreate throws INVALID_DATE and surfaces it as the validation result when tz is not provided', async () => {
    const { result } = renderPipeline([], vi.fn().mockResolvedValue(NO_CONFLICTS), 'omit');

    const outcome = await result.current.validateAndCreate({
      employeeId: 'emp-2',
      date: '2026-02-01',
      startTime: '09:00',
      endTime: '17:00',
      position: 'server',
    });

    expect(outcome.created).toBe(false);
    expect(mockCreateMutateAsync).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(result.current.validationResult?.errors[0]?.message).toBe('INVALID_DATE'),
    );
  });

  it('forceCreate throws INVALID_DATE and does not mutate when tz is not provided', async () => {
    const { result } = renderPipeline([], vi.fn().mockResolvedValue(NO_CONFLICTS), 'omit');

    const created = await result.current.forceCreate({
      employeeId: 'emp-2',
      date: '2026-02-01',
      startTime: '09:00',
      endTime: '17:00',
      position: 'server',
    });

    expect(created).toBe(false);
    expect(mockCreateMutateAsync).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(result.current.validationResult?.errors[0]?.message).toBe('INVALID_DATE'),
    );
  });

  it('validateAndCreate anchors the interval in the given tz, not the browser zone', async () => {
    // Deliberately Asia/Tokyo rather than the file's Chicago default: this
    // test's only evidence that the pipeline used `tz` instead of the host
    // zone is the two disagreeing, and this file sets no host TZ of its own.
    // A Chicago fixture on a Chicago host (which is what CI and most of the
    // team's machines are) makes both implementations agree and the
    // assertion vacuous. Tokyo is a fixed UTC+9 that no runner here uses, so
    // the assertion stays differential wherever it runs — and, being
    // DST-free, it stays a stable constant rather than a date-dependent one.
    const { result } = renderPipeline([], vi.fn().mockResolvedValue(NO_CONFLICTS), 'Asia/Tokyo');

    await result.current.validateAndCreate({
      employeeId: 'emp-2',
      date: '2026-08-12',
      startTime: '06:30',
      endTime: '12:30',
      position: 'server',
    });

    expect(mockCreateMutateAsync).toHaveBeenCalledTimes(1);
    const payload = mockCreateMutateAsync.mock.calls[0][0];
    // 06:30 Tokyo (UTC+9) on 2026-08-12 is 21:30 UTC the PREVIOUS day.
    expect(payload.start_time).toBe('2026-08-11T21:30:00.000Z');
  });
});

describe('useValidatedShiftMutations — createAtTime (TZ-safe timeline path)', () => {
  it('validateAndCreateAtTime mutates immediately when there are no issues', async () => {
    const checkConflicts = vi.fn().mockResolvedValue(NO_CONFLICTS);
    const { result } = renderPipeline([], checkConflicts);

    const outcome = await result.current.validateAndCreateAtTime({
      employeeId: 'emp-2',
      startIso: '2026-02-01T17:00:00.000Z',
      endIso: '2026-02-02T01:00:00.000Z',
      businessDate: '2026-02-01',
      position: 'server',
    });

    expect(outcome.created).toBe(true);
    expect(mockCreateMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockCreateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurant_id: 'rest-1',
        employee_id: 'emp-2',
        start_time: '2026-02-01T17:00:00.000Z',
        end_time: '2026-02-02T01:00:00.000Z',
        position: 'server',
        source: 'manual',
      }),
    );
    expect(result.current.validationResult).toBeNull();
  });

  it('validateAndCreateAtTime returns pending issues (does not mutate) when the RPC reports a conflict', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'on approved time off' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);

    const outcome = await result.current.validateAndCreateAtTime({
      employeeId: 'emp-2',
      startIso: '2026-02-01T17:00:00.000Z',
      endIso: '2026-02-02T01:00:00.000Z',
      businessDate: '2026-02-01',
      position: 'server',
    });

    expect(outcome.created).toBe(false);
    expect(outcome.pendingConflicts).toEqual(rpcConflicts);
    expect(mockCreateMutateAsync).not.toHaveBeenCalled();
  });

  it('forceCreateAtTime mutates regardless of pending issues', async () => {
    const checkConflicts = vi.fn().mockResolvedValue({
      conflicts: [{ has_conflict: true, conflict_type: 'time-off', message: 'c' }],
      hasConflicts: true,
    });
    const { result } = renderPipeline([], checkConflicts);

    const created = await result.current.forceCreateAtTime({
      employeeId: 'emp-2',
      startIso: '2026-02-01T17:00:00.000Z',
      endIso: '2026-02-02T01:00:00.000Z',
      businessDate: '2026-02-01',
      position: 'server',
    });

    expect(created).toBe(true);
    expect(mockCreateMutateAsync).toHaveBeenCalledTimes(1);
  });

  it('TZ regression: writes the restaurant-local wall clock via fromTimestamps, not a host-TZ reconstruction', async () => {
    // Same ISO instants regardless of host TZ — fromTimestamps must round-trip them byte-identically.
    const { result } = renderPipeline([]);

    const startIso = '2026-11-01T05:00:00.000Z';
    const endIso = '2026-11-01T14:00:00.000Z';

    const created = await result.current.forceCreateAtTime({
      employeeId: 'emp-9',
      startIso,
      endIso,
      businessDate: '2026-10-31',
      position: 'cook',
    });

    expect(created).toBe(true);
    expect(mockCreateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ start_time: startIso, end_time: endIso }),
    );
  });
});

describe('useValidatedShiftMutations — validateAndUpdateTime', () => {
  it('updates immediately when there are no issues', async () => {
    const { result } = renderPipeline([]);
    const shift = makeShift({ id: 'shift-9', locked: false });

    const outcome = await result.current.validateAndUpdateTime({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'shift-9',
        start_time: '2026-02-01T15:00:00.000Z',
        end_time: '2026-02-01T23:00:00.000Z',
      }),
    );
  });

  it('returns pending issues without mutating when warnings/conflicts exist', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'Employee has approved time-off' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);
    const shift = makeShift({ id: 'shift-9' });

    const outcome = await result.current.validateAndUpdateTime({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
    });

    expect(outcome.updated).toBe(false);
    expect(outcome.pendingConflicts).toEqual(rpcConflicts);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('excludes the shift being edited from overlap detection (excludeShiftId)', async () => {
    // Same interval as itself — must not self-overlap.
    const shift = makeShift({ id: 'shift-9' });
    const { result } = renderPipeline([shift]);

    const outcome = await result.current.validateAndUpdateTime({
      shift,
      startIso: shift.start_time,
      endIso: shift.end_time,
      businessDate: '2026-01-15',
    });

    expect(outcome.updated).toBe(true);
  });

  it('returns {updated:false} with a lock validationResult for a locked shift and does not mutate', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.validateAndUpdateTime({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
    });

    expect(outcome).toEqual({ updated: false });
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(result.current.validationResult).toEqual(
        expect.objectContaining({
          valid: false,
          errors: [expect.objectContaining({ message: expect.stringMatching(/locked/i) })],
        }),
      ),
    );
  });

  it('updates a locked shift when allowPublished is true', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.validateAndUpdateTime({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      allowPublished: true,
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-locked', allowPublished: true }),
    );
  });

  it('TZ regression: builds the interval via ShiftInterval.fromTimestamps (restaurant-local wall clock preserved), not host-TZ split+create', async () => {
    // Restaurant TZ is America/Los_Angeles; host test-runner TZ is whatever CI uses (unpinned) —
    // fromTimestamps operates purely on the ISO instant, so the wall-clock components of the
    // ISO string sent to the mutation must be byte-identical to what was passed in, regardless
    // of host TZ. The bug this pins: `newStartTime.split('T')` + `ShiftInterval.create()`
    // re-anchors the HH:MM in the *host* TZ, silently shifting the instant.
    const { result } = renderPipeline([]);
    const shift = makeShift({ id: 'shift-tz' });

    // 23:00 restaurant-local the night before a DST fall-back, expressed as its UTC instant.
    const startIso = '2026-11-01T05:00:00.000Z'; // 22:00 America/Chicago (CDT, UTC-5) on Oct 31
    const endIso = '2026-11-01T14:00:00.000Z'; // 08:00 America/Chicago (CST, UTC-6) on Nov 1

    const outcome = await result.current.validateAndUpdateTime({
      shift,
      startIso,
      endIso,
      businessDate: '2026-10-31',
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'shift-tz',
        start_time: startIso,
        end_time: endIso,
      }),
    );
  });
});

describe('useValidatedShiftMutations — validateAndUpdateShift (persists employee/break/notes)', () => {
  it('persists start/end/employee/break/notes together in a single update when there are no issues', async () => {
    const { result } = renderPipeline([]);
    const shift = makeShift({ id: 'shift-9', employee_id: 'emp-1', break_duration: 0, notes: '' });

    const outcome = await result.current.validateAndUpdateShift({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: 'emp-1',
      breakDuration: 45,
      notes: 'Cover the rush',
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'shift-9',
        restaurant_id: 'rest-1',
        start_time: '2026-02-01T15:00:00.000Z',
        end_time: '2026-02-01T23:00:00.000Z',
        employee_id: 'emp-1',
        break_duration: 45,
        notes: 'Cover the rush',
      }),
    );
  });

  it('validates against the NEW employee (reassign-on-save), not the original employee', async () => {
    const checkConflicts = vi.fn().mockResolvedValue(NO_CONFLICTS);
    const shift = makeShift({ id: 'shift-9', employee_id: 'emp-1' });
    const { result } = renderPipeline([shift], checkConflicts);

    await result.current.validateAndUpdateShift({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: 'emp-2',
      breakDuration: 0,
      notes: '',
    });

    expect(checkConflicts).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: 'emp-2' }),
    );
  });

  it('excludes the shift being edited from overlap detection (excludeShiftId)', async () => {
    const shift = makeShift({ id: 'shift-9' });
    const { result } = renderPipeline([shift]);

    const outcome = await result.current.validateAndUpdateShift({
      shift,
      startIso: shift.start_time,
      endIso: shift.end_time,
      businessDate: '2026-01-15',
      employeeId: shift.employee_id,
      breakDuration: 0,
      notes: '',
    });

    expect(outcome.updated).toBe(true);
  });

  it('returns pending issues without mutating when warnings/conflicts exist', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'Employee has approved time-off' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);
    const shift = makeShift({ id: 'shift-9' });

    const outcome = await result.current.validateAndUpdateShift({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: shift.employee_id,
      breakDuration: 0,
      notes: '',
    });

    expect(outcome.updated).toBe(false);
    expect(outcome.pendingConflicts).toEqual(rpcConflicts);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('returns {updated:false} with a lock validationResult for a locked shift and does not mutate', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.validateAndUpdateShift({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: lockedShift.employee_id,
      breakDuration: 0,
      notes: '',
    });

    expect(outcome).toEqual({ updated: false });
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('updates a locked shift when allowPublished is true', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.validateAndUpdateShift({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: lockedShift.employee_id,
      breakDuration: 0,
      notes: '',
      allowPublished: true,
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-locked', allowPublished: true }),
    );
  });
});

describe('useValidatedShiftMutations — forceUpdateShift', () => {
  it('mutates all fields regardless of pending issues', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'conflict' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);
    const shift = makeShift({ id: 'shift-9' });

    const outcome = await result.current.forceUpdateShift({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: 'emp-2',
      breakDuration: 60,
      notes: 'forced',
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'shift-9',
        employee_id: 'emp-2',
        break_duration: 60,
        notes: 'forced',
      }),
    );
  });

  it('returns {updated:false} for a locked shift', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.forceUpdateShift({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: lockedShift.employee_id,
      breakDuration: 0,
      notes: '',
    });

    expect(outcome.updated).toBe(false);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('updates a locked shift when allowPublished is true', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.forceUpdateShift({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      employeeId: lockedShift.employee_id,
      breakDuration: 0,
      notes: '',
      allowPublished: true,
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-locked', allowPublished: true }),
    );
  });
});

describe('useValidatedShiftMutations — forceUpdateTime', () => {
  it('mutates regardless of pending issues', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'conflict' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);
    const shift = makeShift({ id: 'shift-9' });

    const outcome = await result.current.forceUpdateTime({
      shift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledTimes(1);
  });

  it('returns the exact change-log key from the updated_at of the write', async () => {
    mockUpdateMutateAsync.mockResolvedValue(
      makeShift({ id: 'shift-9', updated_at: '2026-11-28T10:00:00.123456+00:00' }),
    );
    const { result } = renderPipeline([]);

    const outcome = await result.current.forceUpdateTime({
      shift: makeShift({ id: 'shift-9' }),
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
    });

    expect(outcome).toEqual({
      updated: true,
      changeLogKey: { changeType: 'updated', updatedAt: '2026-11-28T10:00:00.123456+00:00' },
    });
  });

  it('returns updated: false with a lock validationResult for a locked shift', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.forceUpdateTime({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
    });

    expect(outcome.updated).toBe(false);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(result.current.validationResult).toEqual(
        expect.objectContaining({
          valid: false,
          errors: [expect.objectContaining({ message: expect.stringMatching(/locked/i) })],
        }),
      ),
    );
  });

  it('updates a locked shift when allowPublished is true', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.forceUpdateTime({
      shift: lockedShift,
      startIso: '2026-02-01T15:00:00.000Z',
      endIso: '2026-02-01T23:00:00.000Z',
      businessDate: '2026-02-01',
      allowPublished: true,
    });

    expect(outcome.updated).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-locked', allowPublished: true }),
    );
  });
});

describe('useValidatedShiftMutations — validateAndReassign', () => {
  it('reassigns immediately when there are no issues', async () => {
    const { result } = renderPipeline([]);
    const shift = makeShift({ id: 'shift-9' });

    const outcome = await result.current.validateAndReassign({
      shift,
      newEmployeeId: 'emp-2',
    });

    expect(outcome.reassigned).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-9', employee_id: 'emp-2' }),
    );
  });

  it('returns pending issues without mutating when the new employee has a conflict', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'Employee has approved time-off' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);
    const shift = makeShift({ id: 'shift-9' });

    const outcome = await result.current.validateAndReassign({ shift, newEmployeeId: 'emp-2' });

    expect(outcome.reassigned).toBe(false);
    expect(outcome.pendingConflicts).toEqual(rpcConflicts);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('rejects with LockedShiftError for a locked shift', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    await expect(
      result.current.validateAndReassign({ shift: lockedShift, newEmployeeId: 'emp-2' }),
    ).rejects.toBeInstanceOf(LockedShiftError);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('reassigns a locked shift when allowPublished is true', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const outcome = await result.current.validateAndReassign({
      shift: lockedShift,
      newEmployeeId: 'emp-2',
      allowPublished: true,
    });

    expect(outcome.reassigned).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-locked', employee_id: 'emp-2', allowPublished: true }),
    );
  });
});

describe('useValidatedShiftMutations — forceReassign', () => {
  it('mutates regardless of pending issues', async () => {
    const rpcConflicts: ConflictCheck[] = [
      { has_conflict: true, conflict_type: 'time-off', message: 'conflict' },
    ];
    const checkConflicts = vi.fn().mockResolvedValue({ conflicts: rpcConflicts, hasConflicts: true });
    const { result } = renderPipeline([], checkConflicts);
    const shift = makeShift({ id: 'shift-9' });

    const reassigned = await result.current.forceReassign({ shift, newEmployeeId: 'emp-2' });

    expect(reassigned).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledTimes(1);
  });

  it('rejects with LockedShiftError for a locked shift', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    await expect(
      result.current.forceReassign({ shift: lockedShift, newEmployeeId: 'emp-2' }),
    ).rejects.toBeInstanceOf(LockedShiftError);
    expect(mockUpdateMutateAsync).not.toHaveBeenCalled();
  });

  it('reassigns a locked shift when allowPublished is true', async () => {
    const { result } = renderPipeline([]);
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });

    const reassigned = await result.current.forceReassign({
      shift: lockedShift,
      newEmployeeId: 'emp-2',
      allowPublished: true,
    });

    expect(reassigned).toBe(true);
    expect(mockUpdateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shift-locked', employee_id: 'emp-2', allowPublished: true }),
    );
  });
});

describe('useValidatedShiftMutations — deleteShift', () => {
  it('delegates to useDeleteShift with id + restaurantId', () => {
    const shift = makeShift({ id: 'shift-9', locked: false });
    const { result } = renderPipeline([shift]);

    result.current.deleteShift('shift-9');

    expect(mockDeleteMutate).toHaveBeenCalledWith({ id: 'shift-9', restaurantId: 'rest-1' });
  });

  it('throws a LockedShiftError and does not call the mutation for a locked shift', () => {
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });
    const { result } = renderPipeline([lockedShift]);

    expect(() => result.current.deleteShift('shift-locked')).toThrow(LockedShiftError);
    expect(mockDeleteMutate).not.toHaveBeenCalled();
  });

  it('deletes a locked shift when allowPublished is true', () => {
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });
    const { result } = renderPipeline([lockedShift]);

    result.current.deleteShift('shift-locked', true);

    expect(mockDeleteMutate).toHaveBeenCalledWith({ id: 'shift-locked', restaurantId: 'rest-1' });
  });
});

describe('useValidatedShiftMutations — deleteShiftAsync (awaitable, lock-guarded)', () => {
  it('awaits useDeleteShift.mutateAsync with id + restaurantId and resolves on success', async () => {
    const shift = makeShift({ id: 'shift-9', locked: false });
    const { result } = renderPipeline([shift]);

    await expect(result.current.deleteShiftAsync('shift-9')).resolves.toBeUndefined();

    expect(mockDeleteMutateAsync).toHaveBeenCalledWith({ id: 'shift-9', restaurantId: 'rest-1' });
  });

  it('rejects with LockedShiftError and does not call the mutation for a locked shift', async () => {
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });
    const { result } = renderPipeline([lockedShift]);

    await expect(result.current.deleteShiftAsync('shift-locked')).rejects.toBeInstanceOf(LockedShiftError);
    expect(mockDeleteMutateAsync).not.toHaveBeenCalled();
  });

  it('deletes a locked shift when allowPublished is true', async () => {
    const lockedShift = makeShift({ id: 'shift-locked', locked: true });
    const { result } = renderPipeline([lockedShift]);

    await expect(result.current.deleteShiftAsync('shift-locked', true)).resolves.toBeUndefined();

    expect(mockDeleteMutateAsync).toHaveBeenCalledWith({ id: 'shift-locked', restaurantId: 'rest-1' });
  });

  it('rejects when the underlying mutateAsync rejects', async () => {
    const shift = makeShift({ id: 'shift-9', locked: false });
    const { result } = renderPipeline([shift]);
    mockDeleteMutateAsync.mockRejectedValueOnce(new Error('network error'));

    await expect(result.current.deleteShiftAsync('shift-9')).rejects.toThrow('network error');
  });
});

describe('useValidatedShiftMutations — validationResult / clearValidation', () => {
  it('clearValidation resets validationResult to null', async () => {
    // Built the same way validateAndCreate builds its own interval
    // (ShiftInterval.create with the options.tz threaded through) rather than
    // a hardcoded UTC timestamp — a fixed UTC instant lands on a different
    // restaurant-local calendar day/clock time depending on the zone, so the
    // CLOPEN rest-gap warning below (existing ends 17:00, new starts 18:00,
    // < MIN_REST_HOURS) wouldn't reliably fire. See the sibling
    // 'validateAndCreate returns pending issues' test above for the same
    // pattern.
    const existingInterval = ShiftInterval.create('2026-01-15', '09:00', '17:00', DEFAULT_TZ);
    const existing = makeShift({
      start_time: existingInterval.startAt.toISOString(),
      end_time: existingInterval.endAt.toISOString(),
    });
    const { result } = renderPipeline([existing]);

    await result.current.validateAndCreate({
      employeeId: 'emp-1',
      date: '2026-01-15',
      startTime: '18:00',
      endTime: '20:00',
      position: 'server',
    });

    await waitFor(() => expect(result.current.validationResult).not.toBeNull());

    result.current.clearValidation();

    await waitFor(() => expect(result.current.validationResult).toBeNull());
  });
});
