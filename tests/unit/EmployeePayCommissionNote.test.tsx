import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// U8: staff gross leaves commission out. A note shows when commissions are on.

const NOTE = 'Commission is not included here. Your manager sees it in payroll.';

const hasCommissions = vi.fn();

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant_id: 'r1' } }),
}));

vi.mock('@/hooks/useCurrentEmployee', () => ({
  useCurrentEmployee: () => ({
    currentEmployee: { id: 'e1', name: 'Ana', hourly_rate: 1500, compensation_type: 'hourly' },
    loading: false,
  }),
}));

vi.mock('@/hooks/usePayroll', () => ({
  useMyPayroll: () => ({
    payrollPeriod: {
      employees: [
        {
          employeeId: 'e1',
          regularHours: 10,
          overtimeHours: 0,
          regularPay: 15000,
          overtimePay: 0,
          grossPay: 15000,
          totalTips: 0,
          totalPay: 15000,
          compensationType: 'hourly',
        },
      ],
    },
    loading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/useCommissions', () => ({
  useRestaurantHasCommissions: (restaurantId: string | undefined) => hasCommissions(restaurantId),
}));

import EmployeePay from '@/pages/EmployeePay';

describe('EmployeePay commission note (U8)', () => {
  beforeEach(() => {
    hasCommissions.mockReset();
  });

  it('shows the note under the gross when the restaurant has commissions', () => {
    hasCommissions.mockReturnValue({ data: true });
    render(<EmployeePay />);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(hasCommissions).toHaveBeenCalledWith('r1');
  });

  it('hides the note when the restaurant has no commissions', () => {
    hasCommissions.mockReturnValue({ data: false });
    render(<EmployeePay />);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('hides the note while the check loads', () => {
    hasCommissions.mockReturnValue({ data: undefined });
    render(<EmployeePay />);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });
});
