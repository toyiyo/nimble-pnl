import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import type { WeekPlan } from '@/lib/schedulePlanTemplates';
import type { SchedulePlanTemplate } from '@/types/scheduling';

import { WeekTemplateApplyFlow } from '@/components/scheduling/WeekTemplates/WeekTemplateApplyFlow';

const mutateAsync = vi.fn();

function planWithOneInsert(): WeekPlan {
  return {
    mode: 'replace',
    operations: {
      delete: [],
      change: [],
      insert: [{
        employee_id: 'e-1', start_time: '2099-01-05T15:00:00Z', end_time: '2099-01-05T23:00:00Z',
        break_duration: 0, position: 'Server', notes: null,
      }],
      slots: [],
      keep: [],
    },
    expected: { shifts: [], time_off: [], employees: [] },
    add: [],
    change: [],
    delete: [],
    skip: [],
    flags: { edited_after_apply: [], time_off_cover: [], deleted_day: [] },
    notify: [],
    holiday_hours: 'not_tracked',
    last_apply: null,
  } as unknown as WeekPlan;
}

vi.mock('@/hooks/useWeekTemplatePlan', () => ({
  useWeekTemplatePlan: () => ({ data: planWithOneInsert(), isError: false, isFetching: false, error: null, refetch: vi.fn() }),
  useApplyTemplatePlan: () => ({ mutateAsync, isPending: false }),
  templatePlanErrorMessage: (e: unknown) => String(e),
}));

// The calendar is not under test. A button picks a future week.
vi.mock('@/components/scheduling/TemplateApplyFields', () => ({
  TemplateApplyFields: ({ onSelectDate }: { onSelectDate: (d: Date) => void }) => (
    <button type="button" onClick={() => onSelectDate(new Date(2099, 0, 5))}>Pick week</button>
  ),
}));

vi.mock('@/components/scheduling/WeekTemplates/WeekTemplatePlanReview', () => ({
  WeekTemplatePlanReview: () => <p>Plan review</p>,
}));

const TEMPLATE = { id: 't-1', name: 'QA', shifts: [] } as unknown as SchedulePlanTemplate;

describe('WeekTemplateApplyFlow', () => {
  beforeEach(() => {
    mutateAsync.mockReset();
  });

  it('sends one apply when the user clicks Apply twice before a render (QA bug B1)', async () => {
    // The first apply stays pending, as a slow RPC does.
    mutateAsync.mockReturnValue(new Promise(() => undefined));
    render(<WeekTemplateApplyFlow restaurantId="r-1" tz="America/Chicago" template={TEMPLATE} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Pick week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    const apply = await screen.findByRole('button', { name: 'Apply 1 change' });

    // Two clicks in one task: React has no chance to render the disabled state between them.
    await act(async () => {
      apply.click();
      apply.click();
    });

    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('allows a new apply after the first apply fails', async () => {
    mutateAsync.mockRejectedValueOnce({ code: 'PT409' }).mockReturnValue(new Promise(() => undefined));
    render(<WeekTemplateApplyFlow restaurantId="r-1" tz="America/Chicago" template={TEMPLATE} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Pick week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    const apply = await screen.findByRole('button', { name: 'Apply 1 change' });

    await act(async () => {
      apply.click();
    });
    await act(async () => {
      apply.click();
    });

    expect(mutateAsync).toHaveBeenCalledTimes(2);
  });
});
