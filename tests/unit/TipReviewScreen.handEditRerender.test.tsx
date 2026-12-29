import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TipReviewScreen } from '@/components/tips/TipReviewScreen';
import type { TipShare } from '@/utils/tipPooling';

function makeShares(samCents: number, alexCents: number): TipShare[] {
  return [
    { employeeId: '1', name: 'Server Sam', hours: 8, role: 'Server', amountCents: samCents },
    { employeeId: '2', name: 'Server Alex', hours: 8, role: 'Server', amountCents: alexCents },
  ];
}

function makeProps(initialShares: TipShare[], onApprove = vi.fn<(shares: TipShare[]) => void>()) {
  return {
    totalTipsCents: 10000,
    initialShares,
    shareMethod: 'hours' as const,
    onApprove,
    onSaveDraft: vi.fn(),
  };
}

const editButton = (name: string) => screen.getByRole('button', { name: `Edit tip amount for ${name}` });
const samButton = () => editButton('Server Sam');
const alexButton = () => editButton('Server Alex');

/** Set the tip of one employee to a dollar value and close the input with Enter. */
async function handEdit(user: ReturnType<typeof userEvent.setup>, name: string, dollars: string) {
  await user.click(editButton(name));
  const input = screen.getByRole('spinbutton');
  await user.clear(input);
  await user.type(input, `${dollars}{Enter}`);
}

// From PR #918. These cases check rerenders, a second edit, an empty share list and
// a remount. tests/unit/TipReviewScreen.handEdit.test.tsx (PR #929) checks the message cases.
describe('TipReviewScreen hand edit across rerenders', () => {
  it('keeps a hand edit when the parent sends a new array with equal values', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TipReviewScreen {...makeProps(makeShares(5000, 5000))} />);

    await handEdit(user, 'Server Sam', '0');
    expect(samButton()).toHaveTextContent('$0.00');

    rerender(<TipReviewScreen {...makeProps(makeShares(5000, 5000))} />);

    expect(samButton()).toHaveTextContent('$0.00');
    expect(alexButton()).toHaveTextContent('$100.00');
  });

  it('approves the hand-edited amounts after a rerender with equal values', async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn<(shares: TipShare[]) => void>();
    const { rerender } = render(<TipReviewScreen {...makeProps(makeShares(5000, 5000), onApprove)} />);

    await handEdit(user, 'Server Sam', '0');
    rerender(<TipReviewScreen {...makeProps(makeShares(5000, 5000), onApprove)} />);
    await user.click(screen.getByRole('button', { name: 'Approve tips' }));

    expect(onApprove).toHaveBeenCalledTimes(1);
    const approved = onApprove.mock.calls[0][0];
    // rebalanceAllocations can change the order, so match each amount to its employee.
    const byEmployee = Object.fromEntries(approved.map((s) => [s.employeeId, s.amountCents]));
    expect(byEmployee).toEqual({ '1': 0, '2': 10000 });
  });

  it('shows the new amounts when the parent sends different values', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TipReviewScreen {...makeProps(makeShares(5000, 5000))} />);

    await handEdit(user, 'Server Sam', '0');
    rerender(<TipReviewScreen {...makeProps(makeShares(3000, 7000))} />);

    expect(samButton()).toHaveTextContent('$30.00');
    expect(alexButton()).toHaveTextContent('$70.00');
  });

  it('keeps a second hand edit after a change and then an equal rerender', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TipReviewScreen {...makeProps(makeShares(5000, 5000))} />);

    rerender(<TipReviewScreen {...makeProps(makeShares(3000, 7000))} />);
    expect(samButton()).toHaveTextContent('$30.00');

    await handEdit(user, 'Server Alex', '0');
    expect(alexButton()).toHaveTextContent('$0.00');

    rerender(<TipReviewScreen {...makeProps(makeShares(3000, 7000))} />);

    expect(alexButton()).toHaveTextContent('$0.00');
    expect(samButton()).toHaveTextContent('$100.00');
  });

  it('shows no rows for an empty share array and the new amounts after a refill', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TipReviewScreen {...makeProps(makeShares(5000, 5000))} />);

    await handEdit(user, 'Server Sam', '0');
    rerender(<TipReviewScreen {...makeProps([])} />);

    expect(screen.queryByRole('button', { name: /^Edit tip amount for / })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve tips' })).toBeDisabled();

    rerender(<TipReviewScreen {...makeProps(makeShares(3000, 7000))} />);

    expect(samButton()).toHaveTextContent('$30.00');
    expect(alexButton()).toHaveTextContent('$70.00');
  });

  it('shows the original amounts when the parent remounts with a new key', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TipReviewScreen key="day-1" {...makeProps(makeShares(5000, 5000))} />
    );

    await handEdit(user, 'Server Sam', '0');
    rerender(<TipReviewScreen key="day-2" {...makeProps(makeShares(5000, 5000))} />);

    expect(samButton()).toHaveTextContent('$50.00');
    expect(alexButton()).toHaveTextContent('$50.00');
  });
});
