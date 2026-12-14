import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, useLocation } from 'react-router-dom';

// The Scheduling page showed the "Shift Trades" tab and its approval queue
// to every viewer, regardless of role — a chef with only `view:scheduling`
// could open it and reach approve/reject controls the server now also
// blocks via RLS (design §3). This gates both the tab trigger and its
// panel behind `isResolved && hasCapability('edit:scheduling')`, the same
// capability the server checks (docs/superpowers/specs/
// 2026-08-20-trade-approval-area-grant-design.md §3).

const hasCapabilityMock = vi.fn();
const { useDailyLaborPercentSpy, useScheduledLaborCostsSpy, shiftsRef } = vi.hoisted(() => ({
  useDailyLaborPercentSpy: vi.fn(),
  useScheduledLaborCostsSpy: vi.fn(),
  shiftsRef: { current: [] as Array<{ id: string; status: string }> },
}));
let isResolvedMock = true;
// Shared stub: the real hooks need a QueryClientProvider these tests lack.
vi.mock('@/hooks/useShiftProtection', () => import('../helpers/mockShiftProtection'));

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasCapability: hasCapabilityMock,
    isResolved: isResolvedMock,
  }),
}));

vi.mock('@/components/scheduling/WeekTemplates/WeekTemplatesTab', () => ({
  WeekTemplatesTab: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) => (
    <div data-testid="templates-tab">
      <button onClick={() => onDirtyChange(true)}>make dirty</button>
    </div>
  ),
}));

vi.mock('@/components/scheduling/HourExceptions', () => ({
  HourExceptionsTab: ({ canManage }: { canManage: boolean }) => (
    <div data-testid="hours-tab" data-can-manage={String(canManage)} />
  ),
}));

vi.mock('@/hooks/useHourExceptions', () => ({
  useHourExceptions: () => ({ exceptions: [], loading: false, error: null, refetch: vi.fn() }),
  useHourExceptionMutations: () => ({
    create: { mutate: vi.fn(), isPending: false },
    update: { mutate: vi.fn(), isPending: false },
    remove: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: {
      restaurant_id: 'r1',
      role: 'manager',
      restaurant: { timezone: 'America/Chicago' },
    },
    loading: false,
  }),
}));

vi.mock('@/components/subscription', () => ({
  FeatureGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/hooks/useRestaurantClock', () => ({
  useRestaurantClock: () => ({ today: '2026-08-20' }),
}));

vi.mock('@/hooks/useEmployees', () => ({
  useEmployees: () => ({ employees: [], loading: false, error: null }),
}));

vi.mock('@/hooks/useShifts', () => ({
  useShifts: () => ({ shifts: shiftsRef.current, loading: false, error: null }),
  useDeleteShift: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useDeleteShiftSeries: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useUpdateShiftSeries: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useSeriesInfo: () => ({ seriesCount: 0, lockedCount: 0 }),
}));

vi.mock('@/hooks/useShiftTrades', () => ({
  useShiftTrades: () => ({ trades: [] }),
}));

vi.mock('@/hooks/useTimeOffRequests', () => ({
  useTimeOffRequests: () => ({ timeOffRequests: [] }),
}));

vi.mock('@/pages/SchedulingTimeOffTabBadge', () => ({
  TimeOffTabBadge: () => null,
}));

vi.mock('@/pages/SchedulingDayHeaderContent', () => ({
  ScheduleDayHeaderContent: () => null,
  TODAY_HEADER_CAP_RULE_CLASS: '',
}));

vi.mock('@/pages/SchedulingTimeOffCellContent', () => ({
  SchedulingTimeOffCellContent: () => null,
}));

vi.mock('@/pages/SchedulingWeeklyAvailabilityChip', () => ({
  WeeklyAvailabilityChip: () => null,
}));

vi.mock('@/pages/SchedulingShiftCard', () => ({
  ShiftCard: () => null,
  getShiftStatusClass: () => '',
}));

// The real section needs a QueryClientProvider that these tests lack.
vi.mock('@/components/schedule/TradeHistorySection', () => ({
  TradeHistorySection: () => <div data-testid="trade-history-section" />,
}));

vi.mock('@/components/schedule/TradeRequestDialog', () => ({
  TradeRequestDialog: () => null,
}));

vi.mock('@/components/scheduling/WeekScheduleMobile', () => ({
  WeekScheduleMobile: () => null,
}));

vi.mock('@/hooks/useSchedulePublish', () => ({
  usePublishSchedule: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useUnpublishSchedule: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useWeekPublicationStatus: () => ({ publication: null, isPublished: false, loading: false }),
}));

vi.mock('@/hooks/usePublishedShiftGuard', () => ({
  usePublishedShiftGuard: () => ({
    guardShiftChange: vi.fn((_opts: unknown, commit: () => void) => commit()),
    notifyAfterDeferredCommit: vi.fn(),
    dialog: null,
  }),
}));

vi.mock('@/hooks/useScheduleChangeLogs', () => ({
  useScheduleChangeLogs: () => ({ changeLogs: [], loading: false }),
}));

vi.mock('@/hooks/useScheduledLaborCosts', () => ({
  useScheduledLaborCosts: (...args: unknown[]) => {
    useScheduledLaborCostsSpy(...args);
    return { breakdown: [], dailyCosts: [] };
  },
}));

vi.mock('@/hooks/useDailyLaborPercent', () => ({
  useDailyLaborPercent: (...args: unknown[]) => {
    useDailyLaborPercentSpy(...args);
    return {
      byDay: new Map(),
      isLoading: false,
      hasError: false,
      targetLaborPct: 22,
      lookbackWeeks: 4,
    };
  },
}));

vi.mock('@/hooks/useEmployeeLaborCosts', () => ({
  useEmployeeLaborCosts: () => ({}),
}));

vi.mock('@/components/EmployeeDialog', () => ({
  EmployeeDialog: () => null,
}));

vi.mock('@/hooks/useEmployeePositions', () => ({
  useEmployeePositions: () => ({ positions: [], isLoading: false }),
}));

vi.mock('@/hooks/useEmployeeAreas', () => ({
  useEmployeeAreas: () => ({ areas: [] }),
}));

vi.mock('@/hooks/useAvailability', () => ({
  useEmployeeAvailability: () => ({ availability: [] }),
  useAvailabilityExceptions: () => ({ exceptions: [] }),
}));

vi.mock('@/components/ShiftDialog', () => ({
  ShiftDialog: () => null,
}));

vi.mock('@/components/TimeOffRequestDialog', () => ({
  TimeOffRequestDialog: () => null,
}));

vi.mock('@/components/TimeOffList', () => ({
  TimeOffList: () => null,
}));

vi.mock('@/components/AvailabilityDialog', () => ({
  AvailabilityDialog: () => null,
}));

vi.mock('@/components/AvailabilityExceptionDialog', () => ({
  AvailabilityExceptionDialog: () => null,
}));

vi.mock('@/components/ScheduleStatusBadge', () => ({
  ScheduleStatusBadge: () => null,
}));

vi.mock('@/components/PublishScheduleDialog', () => ({
  PublishScheduleDialog: () => null,
}));

vi.mock('@/components/scheduling/BroadcastOpenShiftsDialog', () => ({
  BroadcastOpenShiftsDialog: () => null,
}));

vi.mock('@/components/ChangeLogDialog', () => ({
  ChangeLogDialog: () => null,
}));

vi.mock('@/components/schedule/TradeApprovalQueue', () => ({
  TradeApprovalQueue: () => <div data-testid="trade-approval-queue" />,
}));

vi.mock('@/components/scheduling/ScheduleMetricsRibbon', () => ({
  ScheduleMetricsRibbon: () => null,
}));

vi.mock('@/hooks/useScheduleLaborBudget', () => ({
  useScheduleLaborBudget: () => ({}),
}));

vi.mock('@/components/scheduling/ScheduleExportDialog', () => ({
  ScheduleExportDialog: () => null,
}));

vi.mock('@/components/scheduling/ShiftPlanner', () => ({
  ShiftPlannerTab: () => null,
}));

vi.mock('@/components/scheduling/ShiftImportSheet', () => ({
  ShiftImportSheet: () => null,
}));

vi.mock('@/components/scheduling/ShiftPlanner/CopyWeekDialog', () => ({
  CopyWeekDialog: () => null,
}));

vi.mock('@/components/scheduling/ShiftPlanner/AvailabilityConflictDialog', () => ({
  AvailabilityConflictDialog: () => null,
}));

vi.mock('@/components/scheduling/TeamAvailabilityGrid', () => ({
  TeamAvailabilityGrid: () => null,
}));

vi.mock('@/components/scheduling/DeleteAvailabilityDialog', () => ({
  DeleteAvailabilityDialog: () => null,
}));

vi.mock('@/components/scheduling/useShiftCopyDnd', () => ({
  useShiftCopyDnd: () => ({
    sensors: [],
    activeDragShift: null,
    highlightedCellId: null,
    conflictDialog: { open: false, data: null },
    handleDragStart: vi.fn(),
    handleDragEnd: vi.fn(),
    handleDragCancel: vi.fn(),
  }),
}));

vi.mock('@/components/scheduling/DraggableShiftCard', () => ({
  DraggableShiftCard: () => null,
}));

vi.mock('@/components/scheduling/DroppableDayCell', () => ({
  DroppableDayCell: () => null,
}));

vi.mock('@/components/scheduling/ShiftDragOverlay', () => ({
  ShiftDragOverlay: () => null,
}));

vi.mock('@/hooks/useCopyWeekShifts', () => ({
  useCopyWeekShifts: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/useSharedWeek', () => ({
  useSharedWeek: () => ({ weekStart: new Date('2026-08-17T00:00:00'), setWeekStart: vi.fn() }),
}));

vi.mock('@/hooks/useShiftTemplates', () => ({
  useShiftTemplates: () => ({ templates: [] }),
  templateAppliesToDay: () => false,
}));

vi.mock('@/hooks/useStaffingSettings', () => ({
  useStaffingSettings: () => ({ effectiveSettings: {} }),
}));

vi.mock('@/components/scheduling/RecurringShiftActionDialog', () => ({
  RecurringShiftActionDialog: () => null,
  RecurringActionType: {},
}));

vi.mock('@/components/bulk-edit/BulkActionBar', () => ({
  BulkActionBar: () => null,
}));

vi.mock('@/components/scheduling/BulkEditShiftsDialog', () => ({
  BulkEditShiftsDialog: () => null,
}));

vi.mock('@/hooks/useBulkShiftActions', () => ({
  useBulkShiftActions: () => ({ bulkDelete: vi.fn(), bulkEdit: vi.fn() }),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import Scheduling from '@/pages/Scheduling';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc">{location.search}</div>;
}

// BrowserRouter shares window.location with the URL setter, as the app does.
function render(_ui?: unknown, url = '/scheduling') {
  window.history.replaceState({}, '', url);
  return rtlRender(
    <BrowserRouter>
      <Scheduling />
      <LocationProbe />
    </BrowserRouter>,
  );
}

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

describe('Scheduling page — Shift Trades tab capability gate', () => {
  beforeEach(() => {
    hasCapabilityMock.mockReset();
    isResolvedMock = true;
  });

  it('shows the Shift Trades tab with edit:scheduling resolved', () => {
    isResolvedMock = true;
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'edit:scheduling');

    render(<Scheduling />);

    expect(screen.getByRole('tab', { name: /shift trades/i })).toBeInTheDocument();
  });

  it('shows the trade history section with edit:scheduling', async () => {
    isResolvedMock = true;
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'edit:scheduling');

    render(<Scheduling />);
    await userEvent.click(screen.getByRole('tab', { name: /shift trades/i }));

    expect(screen.getByTestId('trade-history-section')).toBeInTheDocument();
  });

  it('hides the trade history section with only view:scheduling', () => {
    isResolvedMock = true;
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'view:scheduling');

    render(<Scheduling />);

    expect(screen.queryByRole('tab', { name: /shift trades/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('trade-history-section')).not.toBeInTheDocument();
  });

  it('hides the Shift Trades tab with only view:scheduling', () => {
    isResolvedMock = true;
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'view:scheduling');

    render(<Scheduling />);

    expect(screen.queryByRole('tab', { name: /shift trades/i })).not.toBeInTheDocument();
  });

  it('hides the Shift Trades tab while capabilities are still resolving', () => {
    isResolvedMock = false;
    hasCapabilityMock.mockImplementation(() => true);

    render(<Scheduling />);

    expect(screen.queryByRole('tab', { name: /shift trades/i })).not.toBeInTheDocument();
  });
});

describe('Scheduling page — daily labor percent', () => {
  beforeEach(() => {
    hasCapabilityMock.mockReset();
    useDailyLaborPercentSpy.mockReset();
    useScheduledLaborCostsSpy.mockReset();
    isResolvedMock = true;
    shiftsRef.current = [];
  });

  it('enables the percent only with view:pay_rates and view:pos_sales', () => {
    hasCapabilityMock.mockImplementation((cap: string) =>
      cap === 'view:pay_rates' || cap === 'view:pos_sales',
    );
    render(<Scheduling />);
    expect(useDailyLaborPercentSpy.mock.calls.at(-1)?.[2]).toMatchObject({ enabled: true });
  });

  it('disables the percent without view:pay_rates', () => {
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'view:pos_sales');
    render(<Scheduling />);
    expect(useDailyLaborPercentSpy.mock.calls.at(-1)?.[2]).toMatchObject({ enabled: false });
  });

  it('does not cost cancelled shifts', () => {
    hasCapabilityMock.mockImplementation(() => true);
    shiftsRef.current = [
      { id: 's1', status: 'scheduled' },
      { id: 's2', status: 'cancelled' },
    ];
    render(<Scheduling />);
    const costedShifts = useScheduledLaborCostsSpy.mock.calls.at(-1)?.[0] as Array<{ id: string }>;
    expect(costedShifts.map((shift) => shift.id)).toEqual(['s1']);
  });
});

describe('Scheduling page — tab in the URL', () => {
  beforeEach(() => {
    hasCapabilityMock.mockReset();
    isResolvedMock = true;
  });

  it('shows the Hours tab to a user with only view:scheduling, without edit controls', () => {
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'view:scheduling');
    render(null, '/scheduling?tab=hours');
    expect(screen.getByRole('tab', { name: 'Hours' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByTestId('hours-tab')).toHaveAttribute('data-can-manage', 'false');
  });

  it('passes canManage to the Hours tab with edit:scheduling', () => {
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'edit:scheduling');
    render(null, '/scheduling?tab=hours');
    expect(screen.getByTestId('hours-tab')).toHaveAttribute('data-can-manage', 'true');
  });

  it('opens the tab named in the URL', () => {
    hasCapabilityMock.mockImplementation(() => true);
    render(null, '/scheduling?tab=planner');
    expect(screen.getByRole('tab', { name: /planner/i })).toHaveAttribute('data-state', 'active');
  });

  it('shows a busy skeleton for a gated tab while permissions load', () => {
    isResolvedMock = false;
    hasCapabilityMock.mockImplementation(() => true);
    const { container } = render(null, '/scheduling?tab=trades');
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.getByTestId('loc')).toHaveTextContent('tab=trades');
  });

  it('writes tab=schedule when the viewer cannot open the gated tab', async () => {
    hasCapabilityMock.mockImplementation((cap: string) => cap === 'view:scheduling');
    render(null, '/scheduling?tab=templates');
    await waitFor(() => expect(screen.getByTestId('loc')).not.toHaveTextContent('tab='));
  });

  it('writes a stored group once when the URL has no group', async () => {
    hasCapabilityMock.mockImplementation(() => true);
    localStorage.setItem('schedule-group-by', 'area');
    render(null, '/scheduling');
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('group=area'));
    localStorage.removeItem('schedule-group-by');
  });

  it('writes a stored none group to the URL', async () => {
    hasCapabilityMock.mockImplementation(() => true);
    localStorage.setItem('schedule-group-by', 'none');
    render(null, '/scheduling');
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('group=none'));
    localStorage.removeItem('schedule-group-by');
  });

  it('writes group=none when no group is stored and the URL has none', async () => {
    hasCapabilityMock.mockImplementation(() => true);
    localStorage.removeItem('schedule-group-by');
    render(null, '/scheduling');
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('group=none'));
  });

  it('keeps the dirty templates tab and asks before it leaves', async () => {
    hasCapabilityMock.mockImplementation(() => true);
    render(null, '/scheduling?tab=templates');
    fireEvent.click(screen.getByText('make dirty'));
    fireEvent.mouseDown(screen.getAllByRole('tab')[0], { button: 0 });
    expect(await screen.findByText(/discard unsaved template changes/i)).toBeInTheDocument();
    expect(screen.getByTestId('templates-tab')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /keep editing/i }));
    await waitFor(() => expect(screen.getByTestId('loc')).toHaveTextContent('tab=templates'));
    expect(screen.queryByText(/discard unsaved template changes/i)).not.toBeInTheDocument();
  });

  it('leaves the tab after Discard changes', async () => {
    hasCapabilityMock.mockImplementation(() => true);
    render(null, '/scheduling?tab=templates');
    fireEvent.click(screen.getByText('make dirty'));
    fireEvent.mouseDown(screen.getAllByRole('tab')[0], { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: /discard changes/i }));
    await waitFor(() => expect(screen.queryByTestId('templates-tab')).not.toBeInTheDocument());
    expect(screen.getByTestId('loc')).not.toHaveTextContent('tab=templates');
  });
});
