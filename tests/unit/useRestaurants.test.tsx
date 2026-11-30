/**
 * useRestaurants — React Query conversion + embedded role (Phase 4, task 8b)
 *
 * Design doc: docs/superpowers/specs/2026-07-29-roles-and-areas-design.md
 * ("Keeping usePermissions synchronous" — the two Phase 2.5 caveats).
 * Plan: docs/superpowers/plans/2026-07-29-roles-and-areas-plan.md ("Task 8").
 *
 * Today's `useRestaurants.tsx` is raw `useState` + `useEffect` with a manual
 * `fetchRestaurants` callback — no React Query cache, key, or `staleTime`
 * (CLAUDE.md's "No Manual Caching" rule). This file pins the next shape:
 *
 * - React Query, key `['restaurants', user.id]`, `staleTime: 30000`,
 *   `refetchOnWindowFocus: true` — so a role edit made elsewhere reaches a
 *   signed-in collaborator without a reload.
 * - The `user_restaurants` select is extended to embed the joined role under
 *   `roleRecord` (deliberately not `role` — that's the existing legacy text
 *   column), including its `role_areas` and `role_flags`, in the same round
 *   trip (no extra network call for permissions).
 *
 * This is a data-layer conversion only; there is no UI in this file, so the
 * visual reference (docs/design-reference/roles-and-areas.html /
 * editor.png / editor-dark.png / list.png / mobile.png) does not apply here —
 * it governs task 9's components.
 */
import React, { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRestaurants } from '@/hooks/useRestaurants';

const toastMock = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock('@/lib/chartOfAccountsUtils', () => ({
  createDefaultChartOfAccounts: vi.fn().mockResolvedValue(undefined),
}));

const mockPosthog = vi.hoisted(() => ({
  capture: vi.fn(),
  identify: vi.fn(),
}));

vi.mock('posthog-js', () => ({ default: mockPosthog }));

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

const mockAuth = vi.hoisted(() => ({
  user: { id: 'user-123' } as { id: string } | null,
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => mockAuth,
}));

const roleRecordFixture = {
  id: 'role-chef-id',
  name: 'Chef',
  flavor: 'platform',
  builtin: true,
  role_areas: [
    { area_key: 'inventory', level: 'manage' },
    { area_key: 'recipes', level: 'manage' },
  ],
  role_flags: [],
};

const restaurantRowFixture = {
  id: 'membership-1',
  user_id: 'user-123',
  restaurant_id: 'restaurant-1',
  role: 'chef',
  role_id: 'role-chef-id',
  created_at: '2026-01-01T00:00:00Z',
  restaurant: { id: 'restaurant-1', name: 'Test Restaurant' },
  roleRecord: roleRecordFixture,
};

/** Builds a chainable `.select().eq()` query-builder stub, thenable like the real one. */
function createUserRestaurantsBuilder(resolvedValue: { data: unknown; error: unknown }) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  builder.select = vi.fn().mockReturnValue(builder);
  builder.eq = vi.fn().mockResolvedValue(resolvedValue);
  return builder;
}

function createWrapper(queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
})) {
  const Wrapper = ({ children }: { children: ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  return { Wrapper, queryClient };
}

describe('useRestaurants — React Query conversion with embedded roleRecord', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.user = { id: 'user-123' };
  });

  it('queries user_restaurants keyed by React Query as ["restaurants", user.id] with staleTime 30000 and refetchOnWindowFocus true', async () => {
    const builder = createUserRestaurantsBuilder({ data: [restaurantRowFixture], error: null });
    mockSupabase.from.mockReturnValue(builder);

    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    const entry = queryClient.getQueryCache().find({ queryKey: ['restaurants', 'user-123'] });
    expect(entry).toBeDefined();
    expect(entry?.options.staleTime).toBe(30000);
    expect(entry?.options.refetchOnWindowFocus).toBe(true);
  });

  it('embeds roleRecord:roles(...) with role_areas and role_flags in the select string', async () => {
    const builder = createUserRestaurantsBuilder({ data: [restaurantRowFixture], error: null });
    mockSupabase.from.mockReturnValue(builder);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockSupabase.from).toHaveBeenCalledWith('user_restaurants');
    const selectArg = builder.select.mock.calls[0][0] as string;
    expect(selectArg).toContain('roleRecord:roles');
    expect(selectArg).toContain('role_areas');
    expect(selectArg).toContain('role_flags');
  });

  it('exposes the embedded roleRecord verbatim on each returned restaurant', async () => {
    const builder = createUserRestaurantsBuilder({ data: [restaurantRowFixture], error: null });
    mockSupabase.from.mockReturnValue(builder);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.restaurants).toHaveLength(1);
    expect(result.current.restaurants[0].roleRecord).toEqual(roleRecordFixture);
  });

  it('reports loading true before resolution and false once resolved', async () => {
    const builder = createUserRestaurantsBuilder({ data: [restaurantRowFixture], error: null });
    mockSupabase.from.mockReturnValue(builder);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });

    expect(result.current.loading).toBe(true);

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.restaurants).toHaveLength(1);
  });

  it('does not query user_restaurants when there is no signed-in user', async () => {
    mockAuth.user = null;
    const builder = createUserRestaurantsBuilder({ data: [], error: null });
    mockSupabase.from.mockReturnValue(builder);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });

    // Give any stray async work a tick to settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockSupabase.from).not.toHaveBeenCalled();
    expect(result.current.restaurants).toEqual([]);
  });

  it('refetches the restaurants query after createRestaurant succeeds, so a new role/membership reaches the UI without a reload', async () => {
    const builder = createUserRestaurantsBuilder({ data: [restaurantRowFixture], error: null });
    mockSupabase.from.mockReturnValue(builder);
    mockSupabase.rpc.mockResolvedValue({ data: 'new-restaurant-id', error: null });

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mockSupabase.from).toHaveBeenCalledTimes(1);

    await result.current.createRestaurant({ name: 'New Spot' });

    await waitFor(() => expect(mockSupabase.from).toHaveBeenCalledTimes(2));
  });

  describe('trial_started analytics', () => {
    beforeEach(() => {
      localStorage.clear();
    });

    it('sends one trial_started with restaurant_id, source, plan and trial_ends_at after a successful create', async () => {
      const newRow = {
        ...restaurantRowFixture,
        id: 'membership-2',
        restaurant_id: 'new-restaurant-id',
        role: 'owner',
        restaurant: {
          id: 'new-restaurant-id',
          name: 'New Spot',
          subscription_tier: 'growth',
          subscription_status: 'trialing',
          trial_ends_at: '2026-12-14T12:00:00Z',
        },
      };
      const builder = createUserRestaurantsBuilder({ data: [], error: null });
      mockSupabase.from.mockReturnValue(builder);
      mockSupabase.rpc.mockResolvedValue({ data: 'new-restaurant-id', error: null });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));

      // The refetch after the create returns the new membership row.
      builder.eq.mockResolvedValue({ data: [newRow], error: null });
      await result.current.createRestaurant({ name: 'New Spot' });

      const trialCalls = mockPosthog.capture.mock.calls.filter(([event]) => event === 'trial_started');
      expect(trialCalls).toHaveLength(1);
      expect(trialCalls[0][1]).toEqual({
        $groups: { restaurant: 'new-restaurant-id' },
        restaurant_id: 'new-restaurant-id',
        source: 'signup',
        plan: 'growth',
        trial_ends_at: '2026-12-14T12:00:00Z',
        is_first_restaurant: true,
      });
    });

    it('marks is_first_restaurant false when the user already has a restaurant', async () => {
      const builder = createUserRestaurantsBuilder({ data: [restaurantRowFixture], error: null });
      mockSupabase.from.mockReturnValue(builder);
      mockSupabase.rpc.mockResolvedValue({ data: 'second-restaurant-id', error: null });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));

      await result.current.createRestaurant({ name: 'Second Spot' });

      expect(mockPosthog.capture).toHaveBeenCalledWith('trial_started', expect.objectContaining({
        restaurant_id: 'second-restaurant-id',
        is_first_restaurant: false,
        // The refetch has no row for the new id, so plan is unknown.
        plan: null,
      }));
    });

    it('sends is_first_restaurant null when the restaurant list failed to load', async () => {
      const builder = createUserRestaurantsBuilder({ data: null, error: { message: 'load failed' } });
      mockSupabase.from.mockReturnValue(builder);
      mockSupabase.rpc.mockResolvedValue({ data: 'unknown-list-restaurant-id', error: null });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));

      await result.current.createRestaurant({ name: 'Unknown List Spot' });

      expect(mockPosthog.capture).toHaveBeenCalledWith('trial_started', expect.objectContaining({
        restaurant_id: 'unknown-list-restaurant-id',
        is_first_restaurant: null,
      }));
    });

    it('does not send trial_started when the RPC fails', async () => {
      const builder = createUserRestaurantsBuilder({ data: [], error: null });
      mockSupabase.from.mockReturnValue(builder);
      mockSupabase.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));

      const created = await result.current.createRestaurant({ name: 'Broken Spot' });

      expect(created).toBeNull();
      expect(mockPosthog.capture).not.toHaveBeenCalledWith('trial_started', expect.anything());
    });

    it('sends trial_started only once when the RPC returns the same id for a double submit', async () => {
      const builder = createUserRestaurantsBuilder({ data: [], error: null });
      mockSupabase.from.mockReturnValue(builder);
      mockSupabase.rpc.mockResolvedValue({ data: 'dup-restaurant-id', error: null });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useRestaurants(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));

      await result.current.createRestaurant({ name: 'Dup Spot' });
      await result.current.createRestaurant({ name: 'Dup Spot' });

      const trialCalls = mockPosthog.capture.mock.calls.filter(([event]) => event === 'trial_started');
      expect(trialCalls).toHaveLength(1);
    });
  });
});
