import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { DepositsTab } from '@/components/sales-posting/DepositsTab';

type Props = ComponentProps<typeof DepositsTab>;

function row(action: string, reason: string, extra: Partial<Props['toCheck'][number]> = {}): Props['toCheck'][number] {
  return {
    bank_transaction_id: `id-${action}`, entry_day: '2026-04-08', description: `DEP ${action}`, amount: 485, reason, detail: null,
    action, is_waiting: true, posted_amount: null, expected_amount: 500, before_start_amount: null, total_count: 3, ...extra,
  } as Props['toCheck'][number];
}

function setup(toCheck: Props['toCheck'], canEdit = true) {
  const onPost = vi.fn();
  const onConfirmMatch = vi.fn();
  render(
    <MemoryRouter>
      <DepositsTab deposits={[]} toCheck={toCheck} canEdit={canEdit} isPosting={false} onPost={onPost} onConfirmMatch={onConfirmMatch} />
    </MemoryRouter>,
  );
  return { onPost, onConfirmMatch };
}

describe('DepositsTab, card deposits to check', () => {
  it('gives each row the action of the database', async () => {
    const { onPost, onConfirmMatch } = setup([row('confirm', 'fits_day'), row('post', 'person_cleared'), row('category', 'fits_days')]);

    await userEvent.click(screen.getByRole('button', { name: /confirm the match of DEP confirm/i }));
    await userEvent.click(screen.getByRole('button', { name: /post DEP post/i }));

    expect(onConfirmMatch).toHaveBeenCalledWith('id-confirm');
    expect(onPost).toHaveBeenCalledWith(['id-post']);
    expect(screen.getByRole('link', { name: /DEP category/i })).toHaveAttribute('href', '/banking');
  });

  it('shows no action to a person who cannot edit', () => {
    setup([row('confirm', 'suggested')], false);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says that a negative part is a refund from before the start date', () => {
    setup([row('category', 'crosses_start', { before_start_amount: -80 })]);
    expect(screen.getByText('$80.00 of refunds is from before the start date')).toBeInTheDocument();
  });
});
