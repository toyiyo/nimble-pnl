import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The review screen of the Tips page:
//   1. A manager can leave out an auto-added employee for every share method,
//      not only for 'hours'.
//   2. TipReviewScreen shows "Saving..." only while a save runs. While the
//      saved exclusions load, the buttons are disabled with no "Saving...".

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
];
const EMPTY_PUNCHES: never[] = [];

vi.mock('@/hooks/useEmployees', () => ({
  useEmployees: () => ({ employees: EMPLOYEES, loading: false }),
}));

vi.mock('@/hooks/useTimePunches', () => ({
  useTimePunches: () => ({ punches: EMPTY_PUNCHES, loading: false }),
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
      items: [{ id: 'item-1', tip_split_id: DAILY_SPLIT_ID, employee_id: 'emp-host', amount: 10000, hours_worked: 6 }],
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

const reviewSpy = vi.fn();
vi.mock('@/components/tips/TipReviewScreen', () => ({
  TipReviewScreen: (props: Record<string, unknown>) => {
    reviewSpy(props);
    return <div data-testid="tip-review-stub" />;
  },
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

async function openReview() {
  const user = userEvent.setup();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <Tips />
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Daily Entry' }));
  await user.click(screen.getByRole('button', { name: 'Resume test draft' }));
  await screen.findByTestId('tip-review-stub');
  return user;
}

describe('Tips page — review screen participants', () => {
  beforeEach(() => {
    reviewSpy.mockClear();
    splitState.shareMethod = 'role';
    exclusionsState.isSuccess = true;
    exclusionsState.error = null;
    saveTipSplitSpy.mockClear();
  });

  it.each(['hours', 'role', 'manual'] as const)(
    'shows the include checkbox for share method %s',
    async (method) => {
      splitState.shareMethod = method;
      await openReview();
      expect(
        screen.getByRole('checkbox', { name: 'Include Hana Host in tips' }),
      ).toBeInTheDocument();
    },
  );

  it('asks for a reason when a manager leaves out an employee with hours (share method role)', async () => {
    const user = await openReview();
    await user.click(screen.getByRole('checkbox', { name: 'Include Hana Host in tips' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('does not show "Saving..." while the saved exclusions load', async () => {
    exclusionsState.isSuccess = false;
    await openReview();
    const props = reviewSpy.mock.calls.at(-1)![0];
    expect(props.isSaving).toBe(false);
    expect(props.isSaveBlocked).toBe(true);
  });

  it('unblocks the buttons once the saved exclusions load', async () => {
    await openReview();
    const props = reviewSpy.mock.calls.at(-1)![0];
    expect(props.isSaving).toBe(false);
    expect(props.isSaveBlocked).toBe(false);
  });

  it('keeps the missing-people prompt open when the saved exclusions fail to load before the confirm', async () => {
    const user = await openReview();
    // The exclusions read fails while the prompt is open (for example, a
    // refetch for a draft that another editor created).
    exclusionsState.error = new Error('read failed');
    const props = reviewSpy.mock.calls.at(-1)![0] as { onApprove: (shares: unknown[]) => void };
    act(() => props.onApprove([]));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(screen.getByLabelText('Reason to leave them out'), 'Trainee');
    await user.click(screen.getByRole('button', { name: 'Exclude anyway' }));
    expect(saveTipSplitSpy).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();
  });
});
