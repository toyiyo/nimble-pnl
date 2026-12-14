import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import Goals from '@/pages/Goals';

import type { SalesGoalProgress } from '@/lib/salesGoals';

const mockHasCapability = vi.fn();
const mockPermissions = { isResolved: true, hasCapability: mockHasCapability };
const mockProgress = vi.fn();
const mockRefetch = vi.fn();

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => mockPermissions,
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: {
      restaurant_id: 'rest-1',
      restaurant: { id: 'rest-1', name: 'Test Diner', timezone: 'America/Chicago' },
    },
  }),
}));

vi.mock('@/hooks/useSalesGoals', () => ({
  useSalesGoalProgress: (...args: unknown[]) => mockProgress(...args),
}));

// The card has its own tests. A stub keeps this file on the page states.
vi.mock('@/components/goals/GoalCard', () => ({
  GoalCard: ({ goal }: { goal: SalesGoalProgress }) => <article aria-label={goal.name}>{goal.name}</article>,
}));

function goal(id: string, name: string): SalesGoalProgress {
  return {
    id,
    updated_at: '2026-12-01T00:00:00Z',
    name,
    item_names: [name],
    pos_system: null,
    target_type: 'units',
    target_value: 1000,
    period: 'month',
    periods: [],
  };
}

function setCapabilities(caps: string[]) {
  mockHasCapability.mockImplementation((cap: string) => caps.includes(cap));
}

function setQuery(state: { isLoading?: boolean; error?: Error | null; goals?: SalesGoalProgress[] }) {
  mockProgress.mockReturnValue({
    data: state.goals ? { today: '2026-12-13', goals: state.goals } : undefined,
    isLoading: state.isLoading ?? false,
    error: state.error ?? null,
    refetch: mockRefetch,
  });
}

const MANAGER = ['view:goals', 'manage:goals'];
const CHEF = ['view:goals'];

describe('Goals page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPermissions.isResolved = true;
  });

  it('shows a skeleton before the permissions resolve', () => {
    mockPermissions.isResolved = false;
    setCapabilities([]);
    setQuery({ isLoading: true });
    render(<Goals />);
    expect(screen.getByTestId('goals-permissions-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('You do not have access to goals')).not.toBeInTheDocument();
  });

  it('shows the no-access state without view:goals', () => {
    setCapabilities([]);
    setQuery({});
    render(<Goals />);
    expect(screen.getByText('You do not have access to goals')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new goal/i })).not.toBeInTheDocument();
  });

  it('passes the restaurant id and the time zone to the progress hook', () => {
    setCapabilities(CHEF);
    setQuery({ goals: [] });
    render(<Goals />);
    expect(mockProgress).toHaveBeenCalledWith('rest-1', 'America/Chicago');
  });

  it('shows skeleton cards while the progress loads', () => {
    setCapabilities(MANAGER);
    setQuery({ isLoading: true });
    render(<Goals />);
    expect(screen.getByTestId('goals-loading')).toBeInTheDocument();
  });

  it('shows an error with a Retry button that calls refetch', () => {
    setCapabilities(MANAGER);
    setQuery({ error: new Error('boom') });
    render(<Goals />);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not load goals/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows the intro with a create button for a manager', () => {
    setCapabilities(MANAGER);
    setQuery({ goals: [] });
    render(<Goals />);
    const intro = screen.getByRole('region', { name: /set sales goals/i });
    expect(within(intro).getAllByRole('listitem')).toHaveLength(3);
    expect(within(intro).getByText('Example')).toBeInTheDocument();
    expect(within(intro).getByText(/Waffle bowls/)).toBeInTheDocument();
    expect(within(intro).getByText(/640 of 1,000 this month/)).toBeInTheDocument();
    expect(within(intro).getByRole('button', { name: 'Create your first goal' })).toBeInTheDocument();
    expect(screen.queryByText('Ask someone who manages goals to set one.')).not.toBeInTheDocument();
  });

  it('shows the intro text without a button for a chef', () => {
    setCapabilities(CHEF);
    setQuery({ goals: [] });
    render(<Goals />);
    expect(screen.getByText('Ask someone who manages goals to set one.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create your first goal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new goal/i })).not.toBeInTheDocument();
  });

  it('shows a grid of goal cards', () => {
    setCapabilities(CHEF);
    setQuery({ goals: [goal('g1', 'Waffle bowls'), goal('g2', 'Shakes')] });
    render(<Goals />);
    const grid = screen.getByTestId('goals-grid');
    expect(within(grid).getByRole('article', { name: 'Waffle bowls' })).toBeInTheDocument();
    expect(within(grid).getByRole('article', { name: 'Shakes' })).toBeInTheDocument();
    expect(grid.className).toContain('md:grid-cols-2');
    expect(screen.queryByRole('region', { name: /set sales goals/i })).not.toBeInTheDocument();
  });

  it('shows the New goal button only with manage:goals', () => {
    setCapabilities(MANAGER);
    setQuery({ goals: [goal('g1', 'Waffle bowls')] });
    const { unmount } = render(<Goals />);
    expect(screen.getByRole('button', { name: /new goal/i })).toBeInTheDocument();
    unmount();

    setCapabilities(CHEF);
    setQuery({ goals: [goal('g1', 'Waffle bowls')] });
    render(<Goals />);
    expect(screen.queryByRole('button', { name: /new goal/i })).not.toBeInTheDocument();
  });
});
