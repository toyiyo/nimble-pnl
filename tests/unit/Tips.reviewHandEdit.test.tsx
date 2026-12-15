import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// A hand edit on the tip review screen must stay when the Tips page renders
// again with equal values. A refetch of the time punches gives a new array with
// equal values. The page then sends TipReviewScreen a new initialShares array
// with equal values. That new array must not delete the hand edit.
// The mock harness is a copy of Tips.reviewParticipants.test.tsx, with the real
// TipReviewScreen and two employees.

const DAILY_SPLIT_ID = 'daily-draft-split';

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ loading: false }),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: { restaurant_id: 'restaurant-1' },
  }),
}));

// Stable (module-level) arrays: Tips.tsx effects depend on these references.
const EMPLOYEES = [
  {
    id: 'emp-host',
    restaurant_id: 'restaurant-1',
    name: 'Hana Host',
    position: 'Host',
    status: 'active',
    compensation_type: 'hourly',
    hourly_rate: 1500,
    tip_eligible: true,
    is_active: true,
  },
  {
    id: 'emp-busser',
    restaurant_id: 'restaurant-1',
    name: 'Bo Busser',
    position: 'Host',
    status: 'active',
    compensation_type: 'hourly',
    hourly_rate: 1500,
    tip_eligible: true,
    is_active: true,
  },
];
// The test gives a new array with equal values to copy a refetch of the punches.
const punchState: { punches: never[] } = { punches: [] };

vi.mock('@/hooks/useEmployees', () => ({
  useEmployees: () => ({ employees: EMPLOYEES, loading: false }),
}));

vi.mock('@/hooks/useTimePunches', () => ({
  useTimePunches: () => ({ punches: punchState.punches, loading: false }),
}));

vi.mock('@/hooks/useTipPoolSettings', () => ({
  useTipPoolSettings: () => ({
    settings: null,
    updateSettings: vi.fn(),
    isLoading: false,
  }),
}));

vi.mock('@/hooks/useTipContributionPools', () => ({
  useTipContributionPools: () => ({
    pools: [],
    createPool: vi.fn(),
    updatePool: vi.fn(),
    deletePool: vi.fn(),
    totalContributionPercentage: 0,
  }),
}));

const splitState = { shareMethod: 'role' as 'hours' | 'role' | 'manual' };
const dailySplitsByMethod = {
  hours: makeSplits('hours'),
  role: makeSplits('role'),
  manual: makeSplits('manual'),
};
function makeSplits(shareMethod: 'hours' | 'role' | 'manual') {
  return [
    {
      id: DAILY_SPLIT_ID,
      restaurant_id: 'restaurant-1',
      split_date: '2026-12-08',
      total_amount: 10000,
      status: 'draft',
      share_method: shareMethod,
      tip_source: 'manual',
      notes: null,
      created_by: null,
      approved_by: null,
      approved_at: null,
      created_at: '2026-12-08T00:00:00Z',
      updated_at: '2026-12-08T00:00:00Z',
      items: [
        { id: 'item-1', tip_split_id: DAILY_SPLIT_ID, employee_id: 'emp-host', amount: 5000, hours_worked: 6 },
        { id: 'item-2', tip_split_id: DAILY_SPLIT_ID, employee_id: 'emp-busser', amount: 5000, hours_worked: 6 },
      ],
    },
  ];
}
const EMPTY_SPLITS: never[] = [];
const saveTipSplitSpy = vi.fn();

vi.mock('@/hooks/useTipSplits', () => ({
  MAX_EXCLUSION_REASON_LENGTH: 500,
  useTipSplits: (_restaurantId: string | null, startDate?: string, endDate?: string) => {
    const isDailyCall = !!startDate && startDate === endDate;
    return {
      splits: isDailyCall ? dailySplitsByMethod[splitState.shareMethod] : EMPTY_SPLITS,
      isLoading: false,
      isSuccess: true,
      error: null,
      refetch: vi.fn(),
      saveTipSplit: saveTipSplitSpy,
      isSaving: false,
    };
  },
}));

const exclusionsState: { isSuccess: boolean; error: Error | null } = { isSuccess: true, error: null };
const EMPTY_EXCLUSIONS: never[] = [];

vi.mock('@/hooks/useTipSplitParticipants', () => ({
  useTipSplitParticipants: () => ({
    previousSplitEmployeeIds: null,
    isPreviousLoading: false,
    previousError: null,
    savedExclusions: EMPTY_EXCLUSIONS,
    isExclusionsSuccess: exclusionsState.isSuccess,
    exclusionsError: exclusionsState.error,
    refetchExclusions: () => {},
  }),
}));

vi.mock('@/hooks/useTipPayouts', () => ({
  useTipPayouts: () => ({
    payouts: [],
    createPayouts: vi.fn(),
    isCreating: false,
    deletePayout: vi.fn(),
    isLoading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/usePOSTips', () => ({
  usePOSTipsForDate: () => ({ tipData: null, hasTips: false }),
}));

vi.mock('@/hooks/useAutoSaveTipSettings', () => ({
  useAutoSaveTipSettings: () => undefined,
}));

vi.mock('@/hooks/useTipServerEarnings', () => ({
  useTipServerEarnings: () => ({ saveServerEarnings: vi.fn() }),
}));

vi.mock('@/components/tips/DisputeManager', () => ({
  DisputeManager: () => null,
}));

vi.mock('@/components/tips/TipDraftsList', () => ({
  TipDraftsList: (props: { onResumeDraft: (id: string) => void }) => (
    <button type="button" onClick={() => props.onResumeDraft(DAILY_SPLIT_ID)}>
      Resume test draft
    </button>
  ),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
    })),
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
  },
}));

// Imported AFTER the mocks above so Tips.tsx picks up the mocked modules.
import { Tips } from '../../src/pages/Tips';

const HANA_EDIT = { name: 'Edit tip amount for Hana Host' };
const BO_EDIT = { name: 'Edit tip amount for Bo Busser' };
const hanaButton = () => screen.getByRole('button', HANA_EDIT);
const boButton = () => screen.getByRole('button', BO_EDIT);

function renderTips(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <Tips />
    </QueryClientProvider>
  );
}

describe('Tips page — hand edit on the review screen', () => {
  beforeEach(() => {
    splitState.shareMethod = 'role';
    exclusionsState.isSuccess = true;
    exclusionsState.error = null;
    punchState.punches = [];
    saveTipSplitSpy.mockClear();
  });

  it('keeps a hand edit when the page renders again with a new punch array of equal values', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(renderTips(queryClient));
    await user.click(screen.getByRole('button', { name: 'Daily Entry' }));
    await user.click(screen.getByRole('button', { name: 'Resume test draft' }));
    expect(await screen.findByRole('button', HANA_EDIT)).toHaveTextContent('$50.00');
    expect(boButton()).toHaveTextContent('$50.00');

    await user.click(hanaButton());
    // The amount input has no label. The page also shows hours inputs, so find it by its value.
    const input = screen.getByDisplayValue('50.00');
    await user.clear(input);
    await user.type(input, '0{Enter}');
    expect(hanaButton()).toHaveTextContent('$0.00');

    // A refetch gives a new array with equal values.
    punchState.punches = [];
    rerender(renderTips(queryClient));

    expect(hanaButton()).toHaveTextContent('$0.00');
    expect(boButton()).toHaveTextContent('$100.00');
  });
});
