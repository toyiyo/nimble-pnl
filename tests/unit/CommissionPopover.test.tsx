import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

import { CommissionPopover } from '@/components/payroll/CommissionPopover';

// D8: the Commission value is a PopoverTrigger <button> with
// aria-label="Commission details for {name}". The popover shows the items
// (item, count, amount), the OT premium, and a link to the Commissions page.

function renderPopover(overrides: Partial<React.ComponentProps<typeof CommissionPopover>> = {}) {
  return render(
    <MemoryRouter>
      <CommissionPopover
        employeeName="Ana Diaz"
        commissionPay={1750}
        commissionOtPremium={125}
        commissionItems={[
          { itemName: 'Wine Bottle', quantity: 3, cents: 1500 },
          { itemName: 'Dessert', quantity: 5, cents: 250 },
        ]}
        commissionsHref="/payroll/commissions?tab=payouts&period=last_week"
        {...overrides}
      />
    </MemoryRouter>,
  );
}

describe('CommissionPopover', () => {
  it('shows the amount on a button with an aria-label', () => {
    renderPopover();
    const trigger = screen.getByRole('button', { name: 'Commission details for Ana Diaz' });
    expect(trigger).toHaveTextContent('$17.50');
  });

  it('shows the items, counts, amounts, OT premium and a link when opened', async () => {
    renderPopover();
    await userEvent.click(screen.getByRole('button', { name: 'Commission details for Ana Diaz' }));

    expect(screen.getByText('Wine Bottle')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('$15.00')).toBeInTheDocument();
    expect(screen.getByText('Dessert')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('$2.50')).toBeInTheDocument();
    expect(screen.getByText('$1.25')).toBeInTheDocument();

    const link = screen.getByRole('link', { name: /commissions/i });
    expect(link).toHaveAttribute('href', '/payroll/commissions?tab=payouts&period=last_week');
  });

  it('does not show the OT premium line when it is 0', async () => {
    renderPopover({ commissionOtPremium: 0 });
    await userEvent.click(screen.getByRole('button', { name: 'Commission details for Ana Diaz' }));
    expect(screen.queryByText(/OT premium/i)).not.toBeInTheDocument();
  });

  it('shows a dash and no button when the commission is 0', () => {
    renderPopover({ commissionPay: 0, commissionOtPremium: 0, commissionItems: [] });
    expect(screen.queryByRole('button', { name: /Commission details/ })).not.toBeInTheDocument();
    expect(screen.getByText('-')).toBeInTheDocument();
  });
});
