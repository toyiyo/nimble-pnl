import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';

const { mockRpc, mockLoad, mockPlan } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockLoad: vi.fn(),
  mockPlan: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mockRpc } }));

vi.mock('@/lib/schedulePlanTemplates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/schedulePlanTemplates')>();
  return { ...actual, loadWeekPlanInput: mockLoad, planWeek: mockPlan };
});

import {
  useWeekTemplatePlan,
  useApplyTemplatePlan,
  weekTemplatePlanKey,
  templatePlanErrorMessage,
  WEEK_TEMPLATE_PLAN_STALE_MESSAGE,
} from '@/hooks/useWeekTemplatePlan';

import type { WeekPlan } from '@/lib/schedulePlanTemplates';

const PLAN = {
  mode: 'replace',
  operations: { delete: ['s-1'], change: [], insert: [], slots: [], keep: [] },
  expected: { shifts: [{ id: 's-1', updated_at: '2026-12-01T00:00:00Z' }], time_off: [], employees: [] },
  add: [],
  change: [],
  delete: [],
  skip: [],
  flags: { edited_after_apply: [], time_off_cover: [], deleted_day: [] },
  notify: [],
  holiday_hours: 'not_tracked',
  last_apply: null,
} as unknown as WeekPlan;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

const ARGS = {
  restaurantId: 'rest-1',
  templateId: 'tpl-1',
  mondayISO: '2026-12-21',
  mode: 'replace' as const,
  timeOff: 'skip' as const,
  tz: 'America/Chicago',
};

describe('useWeekTemplatePlan', () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockLoad.mockReset();
    mockPlan.mockReset();
  });

  it('uses the design query key', () => {
    expect(weekTemplatePlanKey('rest-1', 'tpl-1', '2026-12-21', 'fill_gaps', 'trade')).toEqual([
      'week_template_plan', 'rest-1', 'tpl-1', '2026-12-21', 'fill_gaps', 'trade',
    ]);
  });

  it('loads the input and plans the week with the mode and time off', async () => {
    mockLoad.mockResolvedValue({ monday: '2026-12-21', tz: ARGS.tz });
    mockPlan.mockReturnValue(PLAN);
    const { client, wrapper } = setup();

    const { result } = renderHook(() => useWeekTemplatePlan(ARGS), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mockLoad).toHaveBeenCalledWith(expect.anything(), 'rest-1', 'tpl-1', '2026-12-21', 'America/Chicago');
    expect(mockPlan).toHaveBeenCalledWith({ monday: '2026-12-21', tz: ARGS.tz, mode: 'replace', timeOff: 'skip' });
    expect(result.current.data).toBe(PLAN);
    const query = client.getQueryCache().find({
      queryKey: ['week_template_plan', 'rest-1', 'tpl-1', '2026-12-21', 'replace', 'skip'],
    });
    expect(query).toBeDefined();
    expect((query?.options as { staleTime?: number }).staleTime).toBe(0);
  });

  it('does not run without a week', () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useWeekTemplatePlan({ ...ARGS, mondayISO: null }), { wrapper });
    expect(result.current.fetchStatus).toBe('idle');
    expect(mockLoad).not.toHaveBeenCalled();
  });
});

describe('useApplyTemplatePlan', () => {
  beforeEach(() => {
    mockRpc.mockReset();
  });

  it('sends the plan on screen to apply_week_template_plan', async () => {
    mockRpc.mockResolvedValue({ data: { deleted_count: 1 }, error: null });
    const { wrapper } = setup();
    const { result } = renderHook(() => useApplyTemplatePlan('rest-1'), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ templateId: 'tpl-1', mondayISO: '2026-12-21', plan: PLAN });
    });

    expect(mockRpc).toHaveBeenCalledWith('apply_week_template_plan', {
      p_restaurant_id: 'rest-1',
      p_template_id: 'tpl-1',
      p_week_start: '2026-12-21',
      p_mode: 'replace',
      p_operations: PLAN.operations,
      p_expected: PLAN.expected,
    });
  });

  it('invalidates the five keys of the design on success', async () => {
    mockRpc.mockResolvedValue({ data: {}, error: null });
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useApplyTemplatePlan('rest-1'), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ templateId: 'tpl-1', mondayISO: '2026-12-21', plan: PLAN });
    });

    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([
      ['shifts', 'rest-1'],
      ['employees', 'rest-1'],
      ['shift_trades', 'rest-1'],
      ['schedule_change_logs', 'rest-1'],
      ['week_template_plan', 'rest-1'],
    ]));
    expect(keys).toHaveLength(5);
  });

  it('refetches the plan on PT409 and does not invalidate the schedule', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'PT409', message: 'stale' } });
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useApplyTemplatePlan('rest-1'), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ templateId: 'tpl-1', mondayISO: '2026-12-21', plan: PLAN }),
      ).rejects.toMatchObject({ code: 'PT409' });
    });

    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual([['week_template_plan', 'rest-1']]);
  });
});

describe('templatePlanErrorMessage', () => {
  it('gives the design text for each known code', () => {
    expect(templatePlanErrorMessage({ code: 'PT409', message: 'x' })).toBe(WEEK_TEMPLATE_PLAN_STALE_MESSAGE);
    expect(WEEK_TEMPLATE_PLAN_STALE_MESSAGE).toBe(
      'The schedule changed after this preview. Review the new preview, then apply again.',
    );
    expect(templatePlanErrorMessage({ code: '55P03', message: 'x' })).toBe('Another change is in progress. Try again.');
    expect(templatePlanErrorMessage({ code: '42501', message: 'x' })).toBe(
      'You do not have permission to change this schedule.',
    );
    expect(templatePlanErrorMessage({ code: '22023', message: 'Week start must be a Monday' })).toBe(
      'Week start must be a Monday',
    );
  });

  it('falls back to the error message', () => {
    expect(templatePlanErrorMessage(new Error('boom'))).toBe('boom');
  });
});
