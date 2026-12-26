import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { TipReviewScreen } from '@/components/tips/TipReviewScreen';
import type { TipShare } from '@/utils/tipPooling';

const { toastSpy } = vi.hoisted(() => ({ toastSpy: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: toastSpy }) }));

const makeShares = (alice: number, bob: number): TipShare[] => [
  { employeeId: 'a', name: 'Alice', hours: 4, amountCents: alice },
  { employeeId: 'b', name: 'Bob', hours: 4, amountCents: bob },
];

const screenFor = (initialShares: TipShare[], totalTipsCents = 10000, onApprove = vi.fn()) => (
  <TipReviewScreen
    totalTipsCents={totalTipsCents}
    initialShares={initialShares}
    shareMethod="hours"
    onApprove={onApprove}
    onSaveDraft={vi.fn()}
  />
);

const amountOf = (name: string) =>
  screen.getByRole('button', { name: `Edit tip amount for ${name}` });

function editBobToZero({ finish = true } = {}) {
  fireEvent.click(amountOf('Bob'));
  const input = screen.getByRole('spinbutton');
  fireEvent.change(input, { target: { value: '0' } });
  if (finish) fireEvent.blur(input);
}

describe('TipReviewScreen hand edit', () => {
  beforeEach(() => toastSpy.mockClear());

  it('keeps the edit when the shares are calculated again with equal values', () => {
    const onApprove = vi.fn();
    const { rerender } = render(screenFor(makeShares(5000, 5000), 10000, onApprove));
    editBobToZero();
    rerender(screenFor(makeShares(5000, 5000), 10000, onApprove));

    expect(amountOf('Bob')).toHaveTextContent('$0.00');
    expect(amountOf('Alice')).toHaveTextContent('$100.00');
    expect(toastSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Approve tips' }));
    const saved = onApprove.mock.calls[0][0] as TipShare[];
    expect(saved.find((s) => s.employeeId === 'b')?.amountCents).toBe(0);
  });

  it('uses the new shares and shows one message when the total changes after an edit', () => {
    const { rerender } = render(screenFor(makeShares(5000, 5000)));
    editBobToZero();
    rerender(screenFor(makeShares(10000, 10000), 20000));
    expect(amountOf('Bob')).toHaveTextContent('$100.00');
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'The tip shares changed' }));

    // No edit is left, so a second change shows no second message.
    rerender(screenFor(makeShares(15000, 15000), 30000));
    expect(amountOf('Bob')).toHaveTextContent('$150.00');
    expect(toastSpy).toHaveBeenCalledTimes(1);
  });

  it('uses the new shares and shows a message when a person joins after an edit', () => {
    const { rerender } = render(screenFor(makeShares(5000, 5000)));
    editBobToZero();
    rerender(
      screenFor([...makeShares(4000, 3000), { employeeId: 'c', name: 'Cam', hours: 4, amountCents: 3000 }]),
    );
    expect(amountOf('Bob')).toHaveTextContent('$30.00');
    expect(amountOf('Cam')).toHaveTextContent('$30.00');
    expect(toastSpy).toHaveBeenCalledTimes(1);
  });

  it('closes the open amount field when a real change drops the edit', () => {
    const { rerender } = render(screenFor(makeShares(5000, 5000)));
    editBobToZero({ finish: false });
    rerender(screenFor(makeShares(7500, 2500)));
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(amountOf('Bob')).toHaveTextContent('$25.00');
  });

  it('uses fresh shares with no message when there is no edit', () => {
    const { rerender } = render(screenFor(makeShares(5000, 5000)));
    rerender(screenFor(makeShares(7500, 2500)));
    expect(amountOf('Alice')).toHaveTextContent('$75.00');
    expect(amountOf('Bob')).toHaveTextContent('$25.00');
    expect(toastSpy).not.toHaveBeenCalled();
  });
});
