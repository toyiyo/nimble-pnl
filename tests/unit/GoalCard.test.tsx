import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { GoalCard } from '@/components/goals/GoalCard';
import { GoalProgress } from '@/components/goals/GoalProgress';

import type { SalesGoalPeriodProgress, SalesGoalProgress } from '@/lib/salesGoals';

function period(overrides: Partial<SalesGoalPeriodProgress> = {}): SalesGoalPeriodProgress {
  return {
    start: '2026-12-01',
    end: '2026-12-31',
    is_current: true,
    units: 412,
    total_units: 5150,
    target_units: 1000,
    share_pct: 8,
    met: false,
    days_elapsed: 13,
    days_total: 31,
    expected_units: 419.35,
    ...overrides,
  };
}

const history: SalesGoalPeriodProgress[] = [
  period({ start: '2026-11-01', end: '2026-11-30', is_current: false, units: 980, met: false, share_pct: 7.5, target_units: 1000 }),
  period({ start: '2026-10-01', end: '2026-10-31', is_current: false, units: 1200, met: true, share_pct: 9.2, target_units: 1000 }),
  period({ start: '2026-09-01', end: '2026-09-30', is_current: false, units: 700, met: false }),
  period({ start: '2026-08-01', end: '2026-08-31', is_current: false, units: 1000, met: true }),
  period({ start: '2026-07-01', end: '2026-07-31', is_current: false, units: 900, met: false }),
  period({ start: '2026-06-01', end: '2026-06-30', is_current: false, units: 950, met: false }),
];

function unitsGoal(overrides: Partial<SalesGoalProgress> = {}): SalesGoalProgress {
  return {
    id: 'goal-1',
    updated_at: '2026-12-01T00:00:00Z',
    name: 'Waffle bowls',
    item_names: ['Waffle Bowl'],
    pos_system: null,
    target_type: 'units',
    target_value: 1000,
    period: 'month',
    periods: [period(), ...history],
    ...overrides,
  };
}

function percentGoal(overrides: Partial<SalesGoalProgress> = {}): SalesGoalProgress {
  return unitsGoal({
    id: 'goal-2',
    name: 'Shakes share',
    pos_system: 'toast',
    target_type: 'percent',
    target_value: 15,
    period: 'week',
    periods: [
      period({ start: '2026-12-07', end: '2026-12-13', units: 412, total_units: 5150, target_units: 768, share_pct: 8 }),
      period({ start: '2026-11-30', end: '2026-12-06', is_current: false, units: 900, total_units: 6000, target_units: 900, share_pct: 15, met: true }),
    ],
    ...overrides,
  });
}

function renderCard(goal: SalesGoalProgress, canManage = false) {
  const onEdit = vi.fn();
  const onArchive = vi.fn();
  render(<GoalCard goal={goal} canManage={canManage} onEdit={onEdit} onArchive={onArchive} />);
  return { onEdit, onArchive };
}

describe('GoalProgress', () => {
  it.each([
    [0, '0'],
    [50, '50'],
    [120, '100'],
    [-10, '0'],
  ])('clamps value %s to aria-valuenow %s', (value, expected) => {
    render(<GoalProgress value={value} label="Waffle bowls" valueText="412 of 1,000 units" />);
    const bar = screen.getByRole('progressbar', { name: 'Waffle bowls' });
    expect(bar).toHaveAttribute('aria-valuenow', expected);
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
  });

  it('sets aria-valuetext', () => {
    render(<GoalProgress value={41.2} label="Waffle bowls" valueText="412 of 1,000 units" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '412 of 1,000 units');
  });

  it('treats a non-finite value as 0', () => {
    render(<GoalProgress value={Number.NaN} label="Waffle bowls" valueText="0 of 0 units" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });
});

describe('GoalCard', () => {
  it('shows the title, the POS badge, and the period badge', () => {
    renderCard(unitsGoal());
    expect(screen.getByRole('heading', { name: 'Waffle bowls' })).toBeInTheDocument();
    expect(screen.getByText('All POS')).toBeInTheDocument();
    expect(screen.getByText('Monthly')).toBeInTheDocument();
  });

  it('shows the headline and the second line for a units goal', () => {
    renderCard(unitsGoal());
    expect(screen.getByText('412 / 1,000 units')).toBeInTheDocument();
    expect(screen.getByText('8.0% of all units')).toBeInTheDocument();
  });

  it('shows the headline and the second line for a percent goal', () => {
    renderCard(percentGoal());
    expect(screen.getByText('8.0% / 15% of units')).toBeInTheDocument();
    expect(screen.getByText('412 of 768 units needed')).toBeInTheDocument();
    expect(screen.getByText('Toast')).toBeInTheDocument();
    expect(screen.getByText('Weekly')).toBeInTheDocument();
  });

  it('gives the progressbar the goal name and the value text (units)', () => {
    renderCard(unitsGoal());
    const bar = screen.getByRole('progressbar', { name: 'Waffle bowls' });
    expect(bar).toHaveAttribute('aria-valuenow', '41');
    expect(bar).toHaveAttribute('aria-valuetext', '412 of 1,000 units');
  });

  it('clamps the card progressbar to 100 at 120%', () => {
    renderCard(unitsGoal({ periods: [period({ units: 1200, met: true })] }));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  it('gives the progressbar a percent value text (percent goal)', () => {
    renderCard(percentGoal());
    const bar = screen.getByRole('progressbar', { name: 'Shakes share' });
    expect(bar).toHaveAttribute('aria-valuenow', '53');
    expect(bar).toHaveAttribute('aria-valuetext', '8.0% of 15% of units');
  });

  it('shows the pace text', () => {
    renderCard(unitsGoal());
    expect(screen.getByText('Behind pace by 8 units')).toBeInTheDocument();
  });

  it('shows "Goal met" when the current period is met', () => {
    renderCard(unitsGoal({ periods: [period({ units: 1200, met: true })] }));
    expect(screen.getByText('Goal met')).toBeInTheDocument();
  });

  it('shows "Below target" for a percent goal under target', () => {
    renderCard(percentGoal());
    expect(screen.getByText('Below target')).toBeInTheDocument();
  });

  it('shows up to 5 earlier periods with sr-only text', () => {
    renderCard(unitsGoal());
    const list = screen.getByRole('list', { name: 'Earlier periods' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent('November 2026: 980 of 1,000, missed');
    expect(items[1]).toHaveTextContent('October 2026: 1,200 of 1,000, met');
    expect(within(items[0]).getByText('November 2026: 980 of 1,000, missed')).toHaveClass('sr-only');
  });

  it('shows percent text in the history of a percent goal', () => {
    renderCard(percentGoal());
    const list = screen.getByRole('list', { name: 'Earlier periods' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Nov 30 – Dec 6: 15.0% of 15%, met');
  });

  it('does not show the history list when there are no earlier periods', () => {
    renderCard(unitsGoal({ periods: [period()] }));
    expect(screen.queryByRole('list', { name: 'Earlier periods' })).not.toBeInTheDocument();
  });

  it('does not show the actions menu without canManage', () => {
    renderCard(unitsGoal(), false);
    expect(screen.queryByRole('button', { name: 'Actions for Waffle bowls' })).not.toBeInTheDocument();
  });

  it('shows the actions menu with canManage and calls onEdit and onArchive', async () => {
    const goal = unitsGoal();
    const { onEdit, onArchive } = renderCard(goal, true);

    const trigger = screen.getByRole('button', { name: 'Actions for Waffle bowls' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledWith(goal, trigger);

    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledWith(goal, trigger);
  });
});
