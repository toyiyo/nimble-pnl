import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EmployeeDialog } from '@/components/EmployeeDialog';
import type { Employee, EmployeeStatus } from '@/types/scheduling';

const updateMock = vi.fn().mockResolvedValue({ id: 'emp-1' });
const createMock = vi.fn().mockResolvedValue({ id: 'emp-1' });

vi.mock('@/hooks/useEmployees', () => ({
  useCreateEmployee: () => ({ mutateAsync: createMock, isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: updateMock, isPending: false }),
}));

vi.mock('@/hooks/useBulkSetAvailability', () => ({
  useBulkSetAvailability: () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false }),
}));

vi.mock('@/hooks/useShiftTemplates', () => {
  const STABLE_TEMPLATES: never[] = [];
  return {
    useShiftTemplates: () => ({
      templates: STABLE_TEMPLATES,
      loading: false,
      error: null,
      createTemplate: () => Promise.resolve(),
      updateTemplate: () => Promise.resolve(),
      deleteTemplate: () => Promise.resolve(),
    }),
  };
});

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

// A plain input stands in for the position combobox, so a test can pick a
// position with one change event.
vi.mock('@/components/PositionCombobox', () => ({
  PositionCombobox: ({ value, onValueChange }: { value: string; onValueChange: (v: string) => void }) => (
    <input aria-label="Position" value={value} onChange={(e) => onValueChange(e.target.value)} />
  ),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant: { id: 'r1', timezone: 'UTC' } } }),
}));

// EmployeeAppAccessRow (mounted by every EmployeeDialog render) calls useAuth,
// which throws without an AuthProvider by design. Nothing here asserts on app
// access — this just keeps the dialog mountable.
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'caller-1' } }) }));

// This suite tests the is_active/status sync, not the view:pay_rates gate —
// grant the flag so the compensation controls stay interactive.
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ hasCapability: () => true, isResolved: true }),
}));

vi.mock('@/integrations/supabase/client', () => {
  // Recursive fluent-builder mock — must be `any` because the chain can call
  // any subset of methods in any order; a typed interface would require an
  // exhaustive intersection of all Supabase builder return types.
  function makeChain(): any { // eslint-disable-line @typescript-eslint/no-explicit-any -- chainable supabase query mock / partial fixture
    // `chain` is `any` here because the recursive self-reference prevents a
    // concrete type from being declared before the object literal is complete.
    const chain: any = {}; // eslint-disable-line @typescript-eslint/no-explicit-any -- chainable supabase query mock / partial fixture
    chain.select = () => makeChain();
    chain.eq = () => makeChain();
    chain.not = () => makeChain();
    chain.order = () => Promise.resolve({ data: [], error: null });
    chain.is = () => makeChain();
    chain.single = () => Promise.resolve({ data: null, error: null });
    chain.upsert = () => Promise.resolve({ data: null, error: null });
    chain.insert = () => makeChain();
    chain.update = () => makeChain();
    // `resolve` and the return type use `any` to match the overloaded
    // PromiseLike signatures Supabase's query builder emits at runtime.
    chain.then = (resolve: (v: { data: any[]; error: null }) => any) => // eslint-disable-line @typescript-eslint/no-explicit-any -- chainable supabase query mock / partial fixture
      Promise.resolve({ data: [], error: null }).then(resolve);
    chain.catch = () => Promise.resolve({ data: [], error: null });
    return chain;
  }
  return {
    supabase: {
      functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
      from: () => makeChain(),
    },
  };
});

type EmpOverrides = Partial<{ status: EmployeeStatus; is_active: boolean; tip_eligible: boolean | null; position: string }>;
/**
 * An Employee row as the database returns it. A legacy row can hold a null
 * tip_eligible, which the Employee type does not allow.
 */
type EmployeeRow = Omit<Employee, 'tip_eligible'> & { tip_eligible?: boolean | null };
const makeEmployee = (overrides: EmpOverrides): EmployeeRow => ({
  id: 'emp-1',
  restaurant_id: 'r1',
  name: 'Alex Valdez',
  position: 'Server',
  status: 'active' as EmployeeStatus,
  is_active: true,
  compensation_type: 'hourly',
  hourly_rate: 1500,
  employment_type: 'full_time',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...overrides,
});

function renderEdit(employee: EmployeeRow) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <EmployeeDialog open onOpenChange={vi.fn()} restaurantId="r1" employee={employee as Employee} />
    </QueryClientProvider>,
  );
}

function renderCreate() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <EmployeeDialog open onOpenChange={vi.fn()} restaurantId="r1" />
    </QueryClientProvider>,
  );
}

describe('EmployeeDialog — "Shares in tips" switch', () => {
  beforeEach(() => {
    updateMock.mockClear();
    createMock.mockClear();
  });

  it('starts on for a new Server', () => {
    renderCreate();
    expect(screen.getByRole('switch', { name: /shares in tips/i })).toBeChecked();
  });

  it('shows the saved value and sends it on save', async () => {
    renderEdit(makeEmployee({ tip_eligible: false }));
    const toggle = screen.getByRole('switch', { name: /shares in tips/i });
    expect(toggle).not.toBeChecked();

    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: /update employee/i }));
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(updateMock.mock.calls[0][0]).toEqual(expect.objectContaining({ id: 'emp-1', tip_eligible: true }));
  });

  it('reads a null tip_eligible as on (the column default)', () => {
    renderEdit(makeEmployee({ tip_eligible: null }));
    expect(screen.getByRole('switch', { name: /shares in tips/i })).toBeChecked();
  });

  it('keeps a manager\'s saved value when the record says on', () => {
    renderEdit(makeEmployee({ position: 'Manager', tip_eligible: true }));
    expect(screen.getByRole('switch', { name: /shares in tips/i })).toBeChecked();
  });

  it('turns the switch off for a new Manager and sends tip_eligible false on create', async () => {
    renderCreate();
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'Manager' } });
    expect(screen.getByRole('switch', { name: /shares in tips/i })).not.toBeChecked();

    fireEvent.change(screen.getByRole('textbox', { name: 'Employee name' }), { target: { value: 'Dana Lee' } });
    await userEvent.click(screen.getByRole('button', { name: /add employee/i }));

    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(createMock.mock.calls[0][0]).toEqual(
      expect.objectContaining({ name: 'Dana Lee', position: 'Manager', tip_eligible: false }),
    );
  });

  it('keeps the user choice when the position changes after a touch', () => {
    renderCreate();
    const toggle = screen.getByRole('switch', { name: /shares in tips/i });
    fireEvent.click(toggle); // off
    fireEvent.click(toggle); // on again, by hand
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'Manager' } });
    expect(toggle).toBeChecked();
  });

  it('sends null for the salary fields of an hourly employee', async () => {
    renderEdit(makeEmployee({ tip_eligible: false }));
    await userEvent.click(screen.getByRole('switch', { name: /shares in tips/i }));
    await userEvent.click(screen.getByRole('button', { name: /update employee/i }));

    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(updateMock.mock.calls[0][0]).toEqual(
      expect.objectContaining({ salary_amount: null, pay_period_type: null, allocate_daily: null }),
    );
  });
});
