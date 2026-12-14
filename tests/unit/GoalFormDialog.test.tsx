import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { GoalFormDialog } from '@/components/goals/GoalFormDialog';
import { GoalConflictError } from '@/hooks/useSalesGoals';

import type { SalesGoalProgress } from '@/lib/salesGoals';

const mockToast = vi.fn();
const mockMutateAsync = vi.fn();
const mockSave = { mutateAsync: mockMutateAsync, isPending: false };
const mockOptions = vi.fn();

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('@/hooks/useSalesGoals', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useSalesGoals')>();
  return {
    ...actual,
    useSalesGoalItemOptions: (...args: unknown[]) => mockOptions(...args),
    useSaveSalesGoal: () => mockSave,
  };
});

// The picker has its own tests. A stub keeps this file on the form.
vi.mock('@/components/goals/GoalItemPicker', () => ({
  GoalItemPicker: ({
    value,
    onChange,
    id,
  }: {
    value: string[];
    onChange: (names: string[]) => void;
    id?: string;
  }) => (
    <div>
      <button type="button" id={id} onClick={() => onChange([...value, 'Waffle bowl'])}>
        Pick Waffle bowl
      </button>
      <p data-testid="picked">{value.join(',')}</p>
    </div>
  ),
}));

function goal(overrides: Partial<SalesGoalProgress> = {}): SalesGoalProgress {
  return {
    id: 'goal-1',
    updated_at: '2026-12-01T10:00:00.123456+00:00',
    name: 'Waffle bowls',
    item_names: ['Waffle bowl', 'Mini waffle bowl'],
    pos_system: null,
    target_type: 'units',
    target_value: 1000,
    period: 'month',
    periods: [],
    ...overrides,
  };
}

function setOptions(posSystems: string[] | undefined) {
  mockOptions.mockReturnValue({
    data: posSystems ? { items: [], pos_systems: posSystems } : undefined,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  });
}

function renderDialog(props: { goal?: SalesGoalProgress | null; onOpenChange?: (open: boolean) => void } = {}) {
  const onOpenChange = props.onOpenChange ?? vi.fn();
  const utils = render(
    <GoalFormDialog open onOpenChange={onOpenChange} restaurantId="rest-1" goal={props.goal ?? null} />,
  );
  return { ...utils, onOpenChange };
}

function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

function fillCreateForm() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Waffle bowls  ' } });
  // The form label names the picker trigger.
  fireEvent.click(screen.getByRole('button', { name: 'Items' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Number of units' }));
  fireEvent.change(screen.getByLabelText('Target'), { target: { value: '500' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Each week' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSave.isPending = false;
  setOptions(['toast']);
});

describe('GoalFormDialog', () => {
  it('shows the title and the description for a create', () => {
    renderDialog();
    expect(screen.getByRole('dialog', { name: 'New goal' })).toBeInTheDocument();
    expect(mockOptions).toHaveBeenCalledWith('rest-1', true);
  });

  it('sends the create payload, shows a toast, and closes', async () => {
    mockMutateAsync.mockResolvedValue('goal-9');
    const { onOpenChange } = renderDialog();

    fillCreateForm();
    save();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mockMutateAsync).toHaveBeenCalledWith({
      name: 'Waffle bowls',
      item_names: ['Waffle bowl'],
      pos_system: null,
      target_type: 'units',
      target_value: 500,
      period: 'week',
    });
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Goal created' }));
  });

  it('sends a percent target as a number', async () => {
    mockMutateAsync.mockResolvedValue('goal-9');
    renderDialog();

    fillCreateForm();
    fireEvent.click(screen.getByRole('radio', { name: 'Percent of all units' }));
    fireEvent.change(screen.getByLabelText('Target'), { target: { value: '12.5' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Each month' }));
    save();

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ target_type: 'percent', target_value: 12.5, period: 'month' }),
    );
  });

  it('pre-fills an edit and sends the id and the loaded updated_at', async () => {
    mockMutateAsync.mockResolvedValue('goal-1');
    renderDialog({ goal: goal() });

    expect(screen.getByRole('dialog', { name: 'Edit goal' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Waffle bowls');
    expect(screen.getByLabelText('Target')).toHaveValue(1000);
    expect(screen.getByRole('radio', { name: 'Number of units' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Each month' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('picked')).toHaveTextContent('Waffle bowl,Mini waffle bowl');

    save();

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync).toHaveBeenCalledWith({
      id: 'goal-1',
      loadedUpdatedAt: '2026-12-01T10:00:00.123456+00:00',
      name: 'Waffle bowls',
      item_names: ['Waffle bowl', 'Mini waffle bowl'],
      pos_system: null,
      target_type: 'units',
      target_value: 1000,
      period: 'month',
    });
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Goal saved' }));
  });

  it('keeps the draft and the loaded updated_at when the goal prop object changes', async () => {
    mockMutateAsync.mockResolvedValue('goal-1');
    const onOpenChange = vi.fn();
    const { rerender } = renderDialog({ goal: goal(), onOpenChange });

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'My draft' } });

    // A background refetch gives a new object for the same goal.
    rerender(
      <GoalFormDialog
        open
        onOpenChange={onOpenChange}
        restaurantId="rest-1"
        goal={goal({ name: 'Server name', updated_at: '2026-12-02T00:00:00+00:00' })}
      />,
    );

    expect(screen.getByLabelText('Name')).toHaveValue('My draft');
    save();
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'My draft', loadedUpdatedAt: '2026-12-01T10:00:00.123456+00:00' }),
    );
  });

  it('loads the form again when the dialog opens again', () => {
    const onOpenChange = vi.fn();
    const { rerender } = renderDialog({ goal: goal(), onOpenChange });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'My draft' } });

    rerender(<GoalFormDialog open={false} onOpenChange={onOpenChange} restaurantId="rest-1" goal={null} />);
    rerender(<GoalFormDialog open onOpenChange={onOpenChange} restaurantId="rest-1" goal={goal()} />);

    expect(screen.getByLabelText('Name')).toHaveValue('Waffle bowls');
  });

  it('hides the POS select with one POS and shows it with two', () => {
    const { unmount } = renderDialog();
    expect(screen.queryByRole('combobox', { name: 'POS' })).not.toBeInTheDocument();
    unmount();

    setOptions(['toast', 'square']);
    renderDialog();
    expect(screen.getByRole('combobox', { name: 'POS' })).toHaveTextContent('All POS');
  });

  it('shows the POS select for a scoped goal and keeps the stored POS', async () => {
    mockMutateAsync.mockResolvedValue('goal-1');
    renderDialog({ goal: goal({ pos_system: 'square' }) });

    expect(screen.getByRole('combobox', { name: 'POS' })).toHaveTextContent('Square');
    save();
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ pos_system: 'square' }));
  });

  it('keeps the stored POS while the options load', async () => {
    mockMutateAsync.mockResolvedValue('goal-1');
    setOptions(undefined);
    renderDialog({ goal: goal({ pos_system: 'toast' }) });

    save();
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ pos_system: 'toast' }));
  });

  it('ignores an empty value from the goal type and period toggles', () => {
    renderDialog({ goal: goal() });

    // A click on the pressed item makes Radix send ''.
    fireEvent.click(screen.getByRole('radio', { name: 'Number of units' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Each month' }));

    expect(screen.getByRole('radio', { name: 'Number of units' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Each month' })).toHaveAttribute('aria-checked', 'true');
  });

  it('shows the validation messages only after the first submit', async () => {
    renderDialog();

    expect(screen.queryByText('Enter a name.')).not.toBeInTheDocument();
    save();

    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    expect(screen.getByText('Select at least one item.')).toBeInTheDocument();
    expect(screen.getByText('Enter a target.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(mockMutateAsync).not.toHaveBeenCalled();

    // After the first submit, the messages follow the values.
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Waffle bowls' } });
    expect(screen.queryByText('Enter a name.')).not.toBeInTheDocument();
  });

  it('revalidates the target when the goal type changes', async () => {
    renderDialog();
    fillCreateForm();
    fireEvent.change(screen.getByLabelText('Target'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Percent of all units' }));
    save();

    expect(await screen.findByText('Enter a percent from 0.1 to 100.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Number of units' }));
    expect(screen.queryByText('Enter a percent from 0.1 to 100.')).not.toBeInTheDocument();
  });

  it('keeps the dialog open with the draft on GoalConflictError', async () => {
    mockMutateAsync.mockRejectedValue(new GoalConflictError());
    const { onOpenChange } = renderDialog({ goal: goal() });

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'My draft' } });
    save();

    expect(
      await screen.findByText(
        'Someone changed or archived this goal. Close and open it again to see the latest version.',
      ),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('Name')).toHaveValue('My draft');
    expect(mockToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Goal saved' }));
  });

  it('shows an error toast and stays open when the save fails', async () => {
    mockMutateAsync.mockRejectedValue(new Error('network down'));
    const { onOpenChange } = renderDialog({ goal: goal() });

    save();

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Could not save the goal', variant: 'destructive' }),
      ),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('disables Save while the request runs', () => {
    mockSave.isPending = true;
    renderDialog({ goal: goal() });
    expect(screen.getByRole('button', { name: /Sav/ })).toBeDisabled();
  });

  it('does not close on Cancel or Escape while the request runs', () => {
    mockSave.isPending = true;
    const { onOpenChange } = renderDialog({ goal: goal() });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('calls onOpenChange(false) on Cancel', () => {
    const { onOpenChange } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
