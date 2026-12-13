/**
 * Tests for the planner "Today" button in ShiftPlannerTab.
 *
 * "Today" moves to the current week and selects today's day in the
 * Timeline view. It deletes the `day` URL param, so the timeline falls
 * back to today when today is in the week.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ShiftPlannerTab } from '@/components/scheduling/ShiftPlanner/ShiftPlannerTab';

// ─── Mock all heavy hook / component dependencies ─────────────────────────────

// useShiftPlanner — provide minimal stable data
const mockGoToToday = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useShiftPlanner', async () => {
  const actual = await vi.importActual('@/hooks/useShiftPlanner') as Record<string, unknown>;
  return {
    ...actual,
    useShiftPlanner: () => ({
      weekStart: new Date('2026-07-06T00:00:00Z'),
      weekEnd: new Date('2026-07-12T23:59:59Z'),
      weekDays: [
        '2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09',
        '2026-07-10', '2026-07-11', '2026-07-12',
      ],
      goToNextWeek: vi.fn(),
      goToPrevWeek: vi.fn(),
      goToToday: mockGoToToday,
      shifts: [],
      employees: [{ id: 'e1', restaurant_id: 'r1', name: 'Ann', position: 'Server', area: 'Front', is_active: true }],
      isLoading: false,
      error: null,
      validateAndCreate: vi.fn(),
      forceCreate: vi.fn(),
      deleteShift: vi.fn(),
      validationResult: null,
      clearValidation: vi.fn(),
      totalHours: 0,
    }),
  };
});

// useShiftTemplates — return empty templates
vi.mock('@/hooks/useShiftTemplates', async () => {
  const actual = await vi.importActual('@/hooks/useShiftTemplates') as Record<string, unknown>;
  return {
    ...actual,
    useShiftTemplates: () => ({
      templates: [],
      loading: false,
      createTemplate: vi.fn(),
      updateTemplate: vi.fn(),
      hideTemplate: vi.fn(),
      restoreTemplate: vi.fn(),
    }),
  };
});

// useEmployeeAvailability / useAvailabilityExceptions — stub
vi.mock('@/hooks/useAvailability', () => ({
  useEmployeeAvailability: () => ({ availability: [], loading: false }),
  useAvailabilityExceptions: () => ({ exceptions: [], loading: false }),
}));

// useRestaurantContext — provide a minimal restaurant
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: {
      restaurant: { id: 'r1', name: 'Test Restaurant', timezone: 'America/Chicago' },
    },
  }),
}));

// useTimeOffRequests — stub so the render makes no Supabase query
vi.mock('@/hooks/useTimeOffRequests', () => ({
  useTimeOffRequests: () => ({ timeOffRequests: [], loading: false, error: null }),
}));

// usePlannerShiftsIndex — stub
vi.mock('@/hooks/usePlannerShiftsIndex', () => ({
  usePlannerShiftsIndex: () => ({
    coverageByDay: new Map(),
    overviewDays: [],
    shiftsByEmployee: new Map(),
  }),
}));

// useIsMobile — default to non-mobile (desktop); overridden per-test
const mockIsMobile = vi.fn(() => false);
vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => mockIsMobile(),
}));

// use-toast — stub
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

// useGenerateSchedule — stub
vi.mock('@/hooks/useGenerateSchedule', async () => {
  const actual = await vi.importActual('@/hooks/useGenerateSchedule') as Record<string, unknown>;
  return {
    ...actual,
    useGenerateSchedule: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
  };
});

// useWeekStaffingSuggestions — stub (used inside ShiftTimelineTab)
vi.mock('@/hooks/useWeekStaffingSuggestions', () => ({
  useWeekStaffingSuggestions: () => ({
    daySuggestions: new Map(),
    isLoading: false,
    error: null,
  }),
}));

// StaffingOverlay — mock the heavy component that crashes without a full store
vi.mock('@/components/scheduling/ShiftPlanner/StaffingOverlay', () => ({
  StaffingOverlay: () => <div data-testid="staffing-overlay" />,
}));

// GenerateScheduleDialog — mock to avoid QueryClient / useMutation dependency
vi.mock('@/components/scheduling/ShiftPlanner/GenerateScheduleDialog', () => ({
  GenerateScheduleDialog: () => null,
}));

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const DEFAULT_PROPS = {
  restaurantId: 'r1',
  weekStart: new Date('2026-07-06T00:00:00Z'),
  onWeekStartChange: vi.fn(),
  guardShiftChange: vi.fn(async ({ run }: { run: (options: { allowPublished: boolean }) => void | Promise<void> }) => {
    await run({ allowPublished: false });
  }),
  notifyAfterDeferredCommit: vi.fn(),
} as const;

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.search}</div>;
}

function renderTab(props = DEFAULT_PROPS, url = '/scheduling') {
  // useSetSearchParams reads window.location, so keep it in step with the router.
  window.history.replaceState(null, '', url);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ShiftPlannerTab {...props} />
          <LocationProbe />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('ShiftPlannerTab — Today button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsMobile.mockReturnValue(false);
    // Wednesday of the mocked week (2026-07-06 .. 2026-07-12).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 8, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function getPressedDay() {
    const dayGroup = screen.getByRole('group', { name: /select day/i });
    return within(dayGroup).getByRole('button', { pressed: true }).textContent;
  }

  it.each([
    ['another day of this week', '/scheduling?view=timeline&day=2026-07-10', /Fri/],
    ['no day param', '/scheduling?view=timeline', /Wed/],
    ['an empty day param', '/scheduling?view=timeline&day=', /Wed/],
  ])('selects today in the Timeline view when the URL has %s', (_label, url, pressedBefore) => {
    renderTab(DEFAULT_PROPS, url);
    expect(getPressedDay()).toMatch(pressedBefore);

    fireEvent.click(screen.getByRole('button', { name: /today/i }));

    expect(mockGoToToday).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('loc').textContent).toBe('?view=timeline');
    expect(getPressedDay()).toMatch(/Wed/);
  });
});
