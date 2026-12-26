import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import type { WeekPlan } from '@/lib/schedulePlanTemplates';

import { WeekTemplatePlanReview } from '@/components/scheduling/WeekTemplates/WeekTemplatePlanReview';

function basePlan(): WeekPlan {
  return {
    mode: 'replace',
    operations: { delete: [], change: [], insert: [], slots: [], keep: [] },
    expected: { shifts: [], time_off: [], employees: [] },
    add: [],
    change: [],
    delete: [],
    skip: [],
    flags: { edited_after_apply: [], time_off_cover: [], deleted_day: [] },
    notify: [],
    holiday_hours: 'not_tracked',
    last_apply: { applied_at: '2026-12-01T00:00:00Z' },
  };
}

const FLAG = {
  employee_id: 'e-1',
  employee_name: 'Alice',
  day: '2026-12-21',
  start_time: '2026-12-21T15:00:00Z',
  end_time: '2026-12-21T23:00:00Z',
};

describe('WeekTemplatePlanReview', () => {
  it('shows the empty plan text', () => {
    render(<WeekTemplatePlanReview plan={basePlan()} tz="America/Chicago" />);
    expect(screen.getByText('This week already matches the template.')).toBeInTheDocument();
    expect(screen.getByText('Holiday hours are not checked.')).toBeInTheDocument();
  });

  it('shows the no-change text, not the match text, when the plan skips entries', () => {
    const plan = basePlan();
    plan.skip = [{ index: 0, employee_id: 'e-1', employee_name: 'Alice', day: '2026-12-21', reason: 'time_off' }];
    render(<WeekTemplatePlanReview plan={plan} tz="America/Chicago" />);
    expect(screen.getByText('No changes to apply.')).toBeInTheDocument();
    expect(screen.queryByText('This week already matches the template.')).not.toBeInTheDocument();
  });

  it('shows one count row per type above 0 and the first apply line', () => {
    const plan = basePlan();
    plan.last_apply = null;
    plan.operations.insert = [{} as WeekPlan['operations']['insert'][number]];
    plan.add = [{ index: 0, employee_id: 'e-1', employee_name: 'Alice', day: '2026-12-21', start_time: '', end_time: '', position: 'Server', post_for_trade: true }];
    render(<WeekTemplatePlanReview plan={plan} tz="America/Chicago" />);

    expect(screen.getByText('Add')).toBeInTheDocument();
    expect(screen.queryByText('Delete')).not.toBeInTheDocument();
    expect(screen.queryByText('This week already matches the template.')).not.toBeInTheDocument();
    expect(screen.getByText('First apply of this week.')).toBeInTheDocument();
    expect(screen.getByText('1 shift is posted for trade.')).toBeInTheDocument();
  });

  it('lists 10 flag rows at most, then "and N more"', () => {
    const plan = basePlan();
    plan.flags.edited_after_apply = Array.from({ length: 13 }, () => ({ ...FLAG }));
    render(<WeekTemplatePlanReview plan={plan} tz="America/Chicago" />);

    expect(screen.getByText('13 shifts changed by hand after the last apply.')).toBeInTheDocument();
    expect(screen.getAllByText('Alice, Mon, Dec 21, 09:00–17:00')).toHaveLength(10);
    expect(screen.getByText('and 3 more')).toBeInTheDocument();
  });

  it('names the employees to notify', () => {
    const plan = basePlan();
    plan.notify = [
      { employee_id: 'e-1', employee_name: 'Alice' },
      { employee_id: 'e-2', employee_name: 'Bob' },
    ];
    render(<WeekTemplatePlanReview plan={plan} tz="America/Chicago" />);
    expect(
      screen.getByText('2 employees get a message when you publish: Alice, Bob. They see the new times now.'),
    ).toBeInTheDocument();
  });

  it('uses the singular verb for one employee to notify (QA bug B2)', () => {
    const plan = basePlan();
    plan.notify = [{ employee_id: 'e-1', employee_name: 'Alice' }];
    render(<WeekTemplatePlanReview plan={plan} tz="America/Chicago" />);
    expect(
      screen.getByText('1 employee gets a message when you publish: Alice. They see the new times now.'),
    ).toBeInTheDocument();
  });

  it('uses the singular verb for one deleted day (QA bug B2)', () => {
    const plan = basePlan();
    plan.flags.deleted_day = [{ ...FLAG }];
    render(<WeekTemplatePlanReview plan={plan} tz="America/Chicago" />);
    expect(screen.getByText('1 shift deleted by hand after the last apply comes back.')).toBeInTheDocument();
  });
});
