import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { GoalItemPicker } from '@/components/goals/GoalItemPicker';
import type { ItemOptionRow } from '@/lib/salesGoals';

const ROWS: ItemOptionRow[] = [
  { item_name: 'House Burger', pos_system: 'toast', units: 412 },
  { item_name: 'House Burger', pos_system: 'square', units: 88 },
  { item_name: 'Garden Salad', pos_system: 'toast', units: 1200 },
  { item_name: 'Fries', pos_system: 'toast', units: 50 },
];

interface HarnessProps {
  rows?: ItemOptionRow[];
  initial?: string[];
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onChange?: (names: string[]) => void;
}

function Harness({
  rows = ROWS,
  initial = [],
  isLoading = false,
  error = null,
  onRetry = () => {},
  onChange,
}: HarnessProps) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <MemoryRouter>
      <GoalItemPicker
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
        rows={rows}
        isLoading={isLoading}
        error={error}
        onRetry={onRetry}
      />
    </MemoryRouter>
  );
}

async function openPicker() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox'));
  return user;
}

describe('GoalItemPicker — options', () => {
  it('shows one option per name with units and POS badges', async () => {
    render(<Harness />);
    await openPicker();

    const burger = screen.getByRole('option', { name: /House Burger/ });
    expect(within(burger).getByText('500 units')).toBeInTheDocument();
    expect(within(burger).getByText('Toast')).toBeInTheDocument();
    expect(within(burger).getByText('Square')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(3);
  });

  it('filters the options by a case-insensitive substring', async () => {
    render(<Harness />);
    const user = await openPicker();

    await user.type(screen.getByPlaceholderText('Search items...'), 'sAL');

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('Garden Salad');
  });

  it('gives the search input an accessible name', async () => {
    render(<Harness />);
    await openPicker();
    expect(screen.getByRole('combobox', { name: 'Search items' })).toBeInTheDocument();
  });

  it('keeps names that differ only in edge spaces apart for the keyboard', async () => {
    const onChange = vi.fn();
    render(
      <Harness
        rows={[
          { item_name: 'Latte', pos_system: 'toast', units: 9 },
          { item_name: 'Latte ', pos_system: 'toast', units: 3 },
        ]}
        onChange={onChange}
      />,
    );
    const user = await openPicker();
    await user.click(screen.getByPlaceholderText('Search items...'));
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(['Latte ']);
  });

  it('shows "No items match" when the search matches nothing', async () => {
    render(<Harness />);
    const user = await openPicker();

    await user.type(screen.getByPlaceholderText('Search items...'), 'zzz');

    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No items match')).toBeInTheDocument();
  });

  it('shows at most 100 options and the "Type to find more" line', async () => {
    const many: ItemOptionRow[] = Array.from({ length: 130 }, (_, i) => ({
      item_name: `Item ${String(i).padStart(3, '0')}`,
      pos_system: 'toast',
      units: 1,
    }));
    render(<Harness rows={many} />);
    await openPicker();

    expect(screen.getAllByRole('option')).toHaveLength(100);
    expect(screen.getByText('Type to find more')).toBeInTheDocument();
  });

  it('does not show "Type to find more" when all matches fit', async () => {
    render(<Harness />);
    await openPicker();

    expect(screen.queryByText('Type to find more')).not.toBeInTheDocument();
  });
});

describe('GoalItemPicker — selection', () => {
  it('adds a chip when the user selects an option, and keeps the list open', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const user = await openPicker();

    await user.click(screen.getByRole('option', { name: /Garden Salad/ }));

    expect(onChange).toHaveBeenLastCalledWith(['Garden Salad']);
    const chips = screen.getByRole('list', { name: 'Selected items' });
    expect(within(chips).getByText('Garden Salad')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Garden Salad/ })).toBeInTheDocument();
  });

  it('shows a check icon only on a selected option', async () => {
    render(<Harness initial={['Fries']} />);
    await openPicker();

    const fries = screen.getByRole('option', { name: /Fries/ });
    const salad = screen.getByRole('option', { name: /Garden Salad/ });
    expect(within(fries).getByTestId('goal-item-selected')).toBeInTheDocument();
    expect(within(salad).queryByTestId('goal-item-selected')).not.toBeInTheDocument();
  });

  it('removes the item when the user selects a selected option again', async () => {
    const onChange = vi.fn();
    render(<Harness initial={['Fries', 'Garden Salad']} onChange={onChange} />);
    const user = await openPicker();

    await user.click(screen.getByRole('option', { name: /Fries/ }));

    expect(onChange).toHaveBeenLastCalledWith(['Garden Salad']);
  });

  it('removes the item when the user clicks the chip remove button', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={['Fries', 'Garden Salad']} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Remove Fries' }));

    expect(onChange).toHaveBeenLastCalledWith(['Garden Salad']);
    expect(screen.queryByRole('button', { name: 'Remove Fries' })).not.toBeInTheDocument();
  });

  it('shows a saved item with no sales as a chip with the note', () => {
    render(<Harness initial={['Old Special']} />);

    const chips = screen.getByRole('list', { name: 'Selected items' });
    const chip = within(chips).getByRole('listitem');
    expect(chip).toHaveTextContent('Old Special');
    expect(chip).toHaveTextContent('No sales in 90 days');
    expect(screen.getByRole('button', { name: 'Remove Old Special' })).toBeInTheDocument();
  });

  it('does not show the no-sales note on a chip while the options load', () => {
    render(<Harness rows={undefined} isLoading initial={['House Burger']} />);

    const chips = screen.getByRole('list', { name: 'Selected items' });
    expect(within(chips).getByRole('listitem')).not.toHaveTextContent('No sales in 90 days');
  });

  it('lists a saved item with no sales as an option with the note', async () => {
    render(<Harness initial={['Old Special']} />);
    await openPicker();

    const option = screen.getByRole('option', { name: /Old Special/ });
    expect(option).toHaveTextContent('No sales in 90 days');
    expect(within(option).getByTestId('goal-item-selected')).toBeInTheDocument();
  });

  it('shows the count of selected items on the trigger', () => {
    render(<Harness initial={['Fries', 'Garden Salad']} />);

    expect(screen.getByRole('combobox')).toHaveTextContent('2 items selected');
  });

  it('shows the placeholder on the trigger when nothing is selected', () => {
    render(<Harness />);

    expect(screen.getByRole('combobox')).toHaveTextContent('Select items');
  });
});

describe('GoalItemPicker — states', () => {
  it('shows skeleton rows while the options load', async () => {
    render(<Harness rows={undefined} isLoading />);
    await openPicker();

    expect(screen.getByTestId('goal-item-picker-loading')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('shows an error message and a Retry button', async () => {
    const onRetry = vi.fn();
    render(<Harness rows={undefined} error={new Error('boom')} onRetry={onRetry} />);
    const user = await openPicker();

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load items.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state with a link to the integrations page', async () => {
    render(<Harness rows={[]} />);
    await openPicker();

    expect(screen.getByText('No sales in the last 90 days')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /integrations/i })).toHaveAttribute(
      'href',
      '/integrations',
    );
  });
});
