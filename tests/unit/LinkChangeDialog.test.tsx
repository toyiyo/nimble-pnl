import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { LinkChangeDialog } from '@/components/commissions/LinkChangeDialog';
import type { PendingLinkChange } from '@/lib/commissions/peopleTab';

// D9 People tab: a change to a saved match asks for "Starts on" (default today).

const change: PendingLinkChange = {
  pos_employee_id: '7',
  pos_employee_name: 'ANA',
  employee_id: 'e2',
  earns_commission: true,
  name: 'ANA',
  currentFrom: '2026-12-01',
};

describe('LinkChangeDialog', () => {
  it('starts on today and saves the new version from that date', async () => {
    const onSave = vi.fn();
    render(<LinkChangeDialog change={change} today="2026-12-14" saving={false} onSave={onSave} onClose={vi.fn()} />);

    expect(screen.getByLabelText('Starts on')).toHaveValue('2026-12-14');
    expect(screen.getByText('Sales before this date keep the old setting.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith({
      pos_employee_id: '7',
      pos_employee_name: 'ANA',
      employee_id: 'e2',
      earns_commission: true,
      effective_from: '2026-12-14',
    });
  });

  it('shows an error and does not save a date before the current setting', async () => {
    const onSave = vi.fn();
    render(<LinkChangeDialog change={change} today="2026-12-14" saving={false} onSave={onSave} onClose={vi.fn()} />);

    const input = screen.getByLabelText('Starts on');
    await userEvent.clear(input);
    await userEvent.type(input, '2026-11-20');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Pick Dec 1, 2026 or later. The current setting starts on that date.')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('disables the buttons while the save runs', () => {
    render(<LinkChangeDialog change={change} today="2026-12-14" saving onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });
});
