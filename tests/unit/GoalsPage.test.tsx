import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import Goals from '@/pages/Goals';

import type { SalesGoalProgress } from '@/lib/salesGoals';

const mockHasCapability = vi.fn();
const mockPermissions = { isResolved: true, hasCapability: mockHasCapability };
const mockProgress = vi.fn();
const mockRefetch = vi.fn();
const mockArchiveAsync = vi.fn();
const mockArchive = { mutateAsync: mockArchiveAsync, isPending: false };
const mockToast = vi.fn();

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => mockPermissions,
}));

const SELECTED_RESTAURANT = {
  restaurant_id: 'rest-1',
  restaurant: { id: 'rest-1', name: 'Test Diner', timezone: 'America/Chicago' },
};
const mockRestaurantContext: { selectedRestaurant: typeof SELECTED_RESTAURANT | null; loading: boolean } = {
  selectedRestaurant: SELECTED_RESTAURANT,
  loading: false,
};

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => mockRestaurantContext,
}));

vi.mock('@/hooks/useSalesGoals', () => ({
  useSalesGoalProgress: (...args: unknown[]) => mockProgress(...args),
  useArchiveSalesGoal: () => mockArchive,
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

interface CardStubProps {
  goal: SalesGoalProgress;
  onEdit: (goal: SalesGoalProgress, trigger: HTMLButtonElement | null) => void;
  onArchive: (goal: SalesGoalProgress, trigger: HTMLButtonElement | null) => void;
}

// The card has its own tests. A stub keeps this file on the page states.
vi.mock('@/components/goals/GoalCard', () => ({
  GoalCard: ({ goal, onEdit, onArchive }: CardStubProps) => (
    <article aria-label={goal.name}>
      {goal.name}
      <button type="button" onClick={(event) => onEdit(goal, event.currentTarget)}>
        Edit {goal.name}
      </button>
      <button type="button" onClick={(event) => onArchive(goal, event.currentTarget)}>
        Archive {goal.name}
      </button>
    </article>
  ),
}));

interface DialogStubProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  goal: SalesGoalProgress | null;
  onCloseAutoFocus?: (event: Event) => void;
}

// The dialog has its own tests. The stub acts like Radix on close.
vi.mock('@/components/goals/GoalFormDialog', () => ({
  GoalFormDialog: ({ open, onOpenChange, goal, onCloseAutoFocus }: DialogStubProps) =>
    open ? (
      <div role="dialog" aria-label={goal ? `Edit form for ${goal.name}` : 'Create form'}>
        <button
          type="button"
          onClick={() => {
            onOpenChange(false);
            onCloseAutoFocus?.(new Event('focusout', { cancelable: true }));
          }}
        >
          Close form
        </button>
      </div>
    ) : null,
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
    mockRestaurantContext.selectedRestaurant = SELECTED_RESTAURANT;
    mockRestaurantContext.loading = false;
  });

  // QA bug QA-1: an owner with two restaurants and no selection saw the no-access state.
  it('asks the user to select a restaurant when none is selected', () => {
    mockRestaurantContext.selectedRestaurant = null;
    setCapabilities([]);
    setQuery({});
    render(<Goals />);

    expect(screen.getByText('Select a restaurant to see goals.')).toBeInTheDocument();
    expect(screen.queryByText('You do not have access to goals')).not.toBeInTheDocument();
  });

  it('shows a skeleton while the restaurants load', () => {
    mockRestaurantContext.selectedRestaurant = null;
    mockRestaurantContext.loading = true;
    setCapabilities([]);
    setQuery({});
    render(<Goals />);

    expect(screen.getByTestId('goals-permissions-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('You do not have access to goals')).not.toBeInTheDocument();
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

  it('keeps the goal grid when a background refetch fails', () => {
    setCapabilities(CHEF);
    setQuery({ goals: [goal('g1', 'Waffle bowls')], error: new Error('network') });
    render(<Goals />);
    expect(screen.getByTestId('goals-grid')).toBeInTheDocument();
    expect(screen.queryByText(/could not load goals/i)).not.toBeInTheDocument();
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

  it('opens one create dialog from the header and sends focus back on close', () => {
    setCapabilities(MANAGER);
    setQuery({ goals: [goal('g1', 'Waffle bowls')] });
    render(<Goals />);

    const opener = screen.getByRole('button', { name: /new goal/i });
    fireEvent.click(opener);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Create form' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('opens the create dialog from the intro', () => {
    setCapabilities(MANAGER);
    setQuery({ goals: [] });
    render(<Goals />);
    fireEvent.click(screen.getByRole('button', { name: 'Create your first goal' }));
    expect(screen.getByRole('dialog', { name: 'Create form' })).toBeInTheDocument();
  });

  it('opens the edit dialog for a goal and sends focus back to its trigger', () => {
    setCapabilities(MANAGER);
    setQuery({ goals: [goal('g1', 'Waffle bowls'), goal('g2', 'Shakes')] });
    render(<Goals />);

    const trigger = screen.getByRole('button', { name: 'Edit Shakes' });
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Edit form for Shakes' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
    expect(trigger).toHaveFocus();
  });

  it('archives a goal after the confirm and sends focus back to the trigger', async () => {
    mockArchiveAsync.mockResolvedValue('g1');
    setCapabilities(MANAGER);
    setQuery({ goals: [goal('g1', 'Waffle bowls')] });
    render(<Goals />);

    const trigger = screen.getByRole('button', { name: 'Archive Waffle bowls' });
    fireEvent.click(trigger);
    const alert = await screen.findByRole('alertdialog');
    expect(alert).toHaveTextContent('Waffle bowls');

    fireEvent.click(within(alert).getByRole('button', { name: 'Archive' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(mockArchiveAsync).toHaveBeenCalledWith('g1');
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Goal archived' }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('does not archive on Cancel', async () => {
    setCapabilities(MANAGER);
    setQuery({ goals: [goal('g1', 'Waffle bowls')] });
    render(<Goals />);

    fireEvent.click(screen.getByRole('button', { name: 'Archive Waffle bowls' }));
    const alert = await screen.findByRole('alertdialog');
    fireEvent.click(within(alert).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(mockArchiveAsync).not.toHaveBeenCalled();
  });

  it('shows an error toast when the archive fails', async () => {
    mockArchiveAsync.mockRejectedValue(new Error('network down'));
    setCapabilities(MANAGER);
    setQuery({ goals: [goal('g1', 'Waffle bowls')] });
    render(<Goals />);

    fireEvent.click(screen.getByRole('button', { name: 'Archive Waffle bowls' }));
    const alert = await screen.findByRole('alertdialog');
    fireEvent.click(within(alert).getByRole('button', { name: 'Archive' }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Could not archive the goal', variant: 'destructive' }),
      ),
    );
  });
});
