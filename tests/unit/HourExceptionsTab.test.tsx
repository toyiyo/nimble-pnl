import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { HourException } from '@/lib/hourExceptions';

const listMock = vi.fn();
const createMutate = vi.fn();
const updateMutate = vi.fn();
const removeMutate = vi.fn();
const refetchMock = vi.fn();

vi.mock('@/hooks/useHourExceptions', () => ({
  useHourExceptions: (...args: unknown[]) => listMock(...args),
  useHourExceptionMutations: () => ({
    create: { mutate: createMutate, isPending: false },
    update: { mutate: updateMutate, isPending: false },
    remove: { mutate: removeMutate, isPending: false },
  }),
}));

const clock = vi.hoisted(() => ({ today: '2026-12-14' }));

vi.mock('@/hooks/useRestaurantClock', () => ({
  useRestaurantClock: () => ({ today: clock.today }),
}));

import { HourExceptionsTab } from '@/components/scheduling/HourExceptions';

function row(overrides: Partial<HourException>): HourException {
  return {
    id: 'ex-1',
    restaurant_id: 'r1',
    exception_date: '2026-12-25',
    kind: 'closed',
    open_time: null,
    close_time: null,
    label: 'Christmas',
    created_by: null,
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

const ROWS: HourException[] = [
  row({ id: 'past', exception_date: '2026-11-26', label: 'Thanksgiving' }),
  row({ id: 'xmas' }),
  row({
    id: 'nye',
    exception_date: '2026-12-31',
    kind: 'early_close',
    close_time: '15:00:00',
    label: 'New Year Eve',
  }),
];

function setList(overrides: Partial<{ exceptions: HourException[]; loading: boolean; error: unknown }>) {
  listMock.mockReturnValue({
    exceptions: [],
    loading: false,
    error: null,
    refetch: refetchMock,
    ...overrides,
  });
}

describe('HourExceptionsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clock.today = '2026-12-14';
    setList({});
  });

  it('shows the title and the subtitle', () => {
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(screen.getByRole('heading', { name: 'Hours' })).toBeInTheDocument();
    expect(
      screen.getByText('Days that the restaurant closes, opens late, or closes early.'),
    ).toBeInTheDocument();
  });

  it('shows skeleton rows while it loads', () => {
    setList({ loading: true });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(screen.getByTestId('hour-exceptions-loading')).toBeInTheDocument();
  });

  it('shows an error with a Retry button that refetches', async () => {
    setList({ error: new Error('boom') });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(screen.getByText(/did not load/i)).toBeInTheDocument();
    expect(screen.queryByText('boom')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchMock).toHaveBeenCalled();
  });

  it('shows the empty state with an Add button for a manager', () => {
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(screen.getByText(/no upcoming hour exceptions/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /add exception/i }).length).toBeGreaterThan(0);
  });

  it('shows upcoming rows only, and past rows when "Show past" is on', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(screen.getByText('Fri, Dec 25, 2026')).toBeInTheDocument();
    expect(screen.getByText('Thu, Dec 31, 2026')).toBeInTheDocument();
    expect(screen.getByText('Closes 3:00 PM')).toBeInTheDocument();
    expect(screen.getByText('Christmas')).toBeInTheDocument();
    expect(screen.queryByText('Thanksgiving')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('switch', { name: 'Show past' }));
    expect(screen.getByText('Thanksgiving')).toBeInTheDocument();
  });

  it('shows Add, Edit, and Delete controls for a manager', () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(screen.getByRole('button', { name: /add exception/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Fri, Dec 25' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Fri, Dec 25' })).toBeInTheDocument();
  });

  it('hides Add, Edit, and Delete controls for a read-only user', () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage={false} />);
    expect(screen.getByText('Christmas')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add exception/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^delete/i })).not.toBeInTheDocument();
  });

  it('opens the add dialog with the restaurant today as the default date', async () => {
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getAllByRole('button', { name: /add exception/i })[0]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Date')).toHaveValue('2026-12-14');
  });

  it('shows a form error under the time field and disables Save', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit Thu, Dec 31' }));
    const dialog = await screen.findByRole('dialog');
    const time = within(dialog).getByLabelText('Close time');
    expect(time).toHaveValue('15:00');
    await userEvent.clear(time);
    expect(time).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByText('Enter a close time.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('sends the update with the row id and the form', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit Thu, Dec 31' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(updateMutate).toHaveBeenCalledWith(
      {
        id: 'nye',
        form: { date: '2026-12-31', kind: 'early_close', time: '15:00', label: 'New Year Eve' },
      },
      expect.any(Object),
    );
  });

  // QA bug B1: a double-click on Save sent two inserts. The second insert got
  // the 23505 duplicate error, and the dialog stayed open with an error toast.
  it('sends one create when the user double-clicks Save', async () => {
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getAllByRole('button', { name: /add exception/i })[0]);
    const dialog = await screen.findByRole('dialog');
    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Save' }));
    expect(createMutate).toHaveBeenCalledTimes(1);
  });

  it('allows a new create after the first create fails', async () => {
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getAllByRole('button', { name: /add exception/i })[0]);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const options = createMutate.mock.calls[0][1] as { onSettled?: () => void };
    options.onSettled?.();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(createMutate).toHaveBeenCalledTimes(2);
  });

  it('asks for confirmation before a delete and names the date', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete Fri, Dec 25' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Fri, Dec 25, 2026/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(removeMutate).toHaveBeenCalledWith('xmas', expect.any(Object));
  });

  it('keeps an open draft when restaurant-local today changes', async () => {
    const { rerender } = render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getAllByRole('button', { name: /add exception/i })[0]);
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Label (optional)'), 'Staff party');
    clock.today = '2026-12-15';
    rerender(<HourExceptionsTab restaurantId="r1" canManage />);
    expect(within(dialog).getByLabelText('Label (optional)')).toHaveValue('Staff party');
    expect(within(dialog).getByLabelText('Date')).toHaveValue('2026-12-14');
  });

  it('keeps the dialog open while a save is pending', async () => {
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    await userEvent.click(screen.getAllByRole('button', { name: /add exception/i })[0]);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const options = createMutate.mock.calls[0][1] as { onSettled?: () => void };
    options.onSettled?.();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('returns focus to the Edit button when the edit dialog closes', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    const editButton = screen.getByRole('button', { name: 'Edit Thu, Dec 31' });
    await userEvent.click(editButton);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(editButton).toHaveFocus());
  });

  it('returns focus to the Delete button when the user cancels a delete', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    const deleteButton = screen.getByRole('button', { name: 'Delete Fri, Dec 25' });
    await userEvent.click(deleteButton);
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(deleteButton).toHaveFocus());
  });

  it('returns focus to the clicked button when a click does not focus it (Safari)', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    const editButton = screen.getByRole('button', { name: 'Edit Thu, Dec 31' });
    // fireEvent.click does not move focus, as in Safari on macOS.
    fireEvent.click(editButton);
    expect(editButton).not.toHaveFocus();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(editButton).toHaveFocus());
  });

  it('returns focus to the Delete button when a click does not focus it (Safari)', async () => {
    setList({ exceptions: ROWS });
    render(<HourExceptionsTab restaurantId="r1" canManage />);
    const deleteButton = screen.getByRole('button', { name: 'Delete Fri, Dec 25' });
    fireEvent.click(deleteButton);
    expect(deleteButton).not.toHaveFocus();
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(deleteButton).toHaveFocus());
  });
});
