/**
 * Unit Tests: Shift Series Hooks
 *
 * Tests for useDeleteShiftSeries and useUpdateShiftSeries hooks in useShifts.tsx:
 * - Scope filtering ('this', 'following', 'all')
 * - Locked shift preservation
 * - Error handling and toast notifications
 * - Cache invalidation after mutations
 * - Optimistic updates and rollback
 */

import React, { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  useDeleteShiftSeries,
  useUpdateShiftSeries,
  useSeriesInfo,
} from '@/hooks/useShifts';
import { Shift } from '@/types/scheduling';

// Mock Supabase client
const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

// Mock toast
const mockToast = vi.hoisted(() => vi.fn());

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}));

// Helper to create mock shifts
const createMockShift = (overrides: Partial<Shift> = {}): Shift => ({
  id: 'shift-1',
  restaurant_id: 'rest-123',
  employee_id: 'emp-1',
  start_time: '2026-01-10T09:00:00Z',
  end_time: '2026-01-10T17:00:00Z',
  break_duration: 30,
  position: 'Server',
  status: 'scheduled',
  is_recurring: true,
  is_published: false,
  locked: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...overrides,
});

type QueryBuilder = {
  select: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  or: ReturnType<typeof vi.fn>;
  gte: ReturnType<typeof vi.fn>;
};

// Helper: Create React Query wrapper with cache access
const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  const Wrapper = ({ children }: { children: ReactNode }) => {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };

  return { Wrapper, queryClient };
};

// Helper: Create mock query builder for delete operations
const createDeleteQueryBuilder = (
  countResult: { count: number | null; error: Error | null } = { count: 0, error: null },
  deleteResult: { data: { id: string }[] | null; error: Error | null } = { data: [], error: null }
): QueryBuilder => {
  const builder: QueryBuilder = {
    select: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
  };

  // For count queries (head: true)
  builder.select.mockImplementation((_: string, options?: { count?: string; head?: boolean }) => {
    if (options?.head) {
      return {
        ...builder,
        eq: vi.fn().mockReturnValue({
          ...builder,
          eq: vi.fn().mockResolvedValue(countResult),
          or: vi.fn().mockReturnValue({
            ...builder,
            eq: vi.fn().mockReturnValue({
              ...builder,
              gte: vi.fn().mockReturnValue({
                ...builder,
                eq: vi.fn().mockResolvedValue(countResult),
              }),
              eq: vi.fn().mockResolvedValue(countResult),
            }),
            gte: vi.fn().mockReturnValue({
              ...builder,
              eq: vi.fn().mockReturnValue({
                ...builder,
                eq: vi.fn().mockResolvedValue(countResult),
              }),
            }),
          }),
        }),
        or: vi.fn().mockReturnValue({
          ...builder,
          eq: vi.fn().mockReturnValue({
            ...builder,
            eq: vi.fn().mockResolvedValue(countResult),
          }),
          gte: vi.fn().mockReturnValue({
            ...builder,
            eq: vi.fn().mockReturnValue({
              ...builder,
              eq: vi.fn().mockResolvedValue(countResult),
            }),
          }),
        }),
      };
    }
    return builder;
  });

  // For delete/update operations that return data
  builder.delete.mockReturnValue({
    ...builder,
    eq: vi.fn().mockReturnValue({
      ...builder,
      eq: vi.fn().mockReturnValue({
        ...builder,
        select: vi.fn().mockResolvedValue(deleteResult),
      }),
      select: vi.fn().mockResolvedValue(deleteResult),
    }),
    or: vi.fn().mockReturnValue({
      ...builder,
      gte: vi.fn().mockReturnValue({
        ...builder,
        eq: vi.fn().mockReturnValue({
          ...builder,
          eq: vi.fn().mockReturnValue({
            ...builder,
            select: vi.fn().mockResolvedValue(deleteResult),
          }),
        }),
      }),
      eq: vi.fn().mockReturnValue({
        ...builder,
        eq: vi.fn().mockReturnValue({
          ...builder,
          select: vi.fn().mockResolvedValue(deleteResult),
        }),
      }),
    }),
  });

  return builder;
};

// Simplified approach - mock at the operation level
const setupMockForScope = (
  scope: 'this' | 'following' | 'all',
  lockedCount: number = 0,
  deletedCount: number = 1,
  error: Error | null = null
) => {
  const deletedIds = Array.from({ length: deletedCount }, (_, i) => ({ id: `deleted-${i}` }));

  // Mock RPC functions for 'following' and 'all' scopes
  mockSupabase.rpc.mockImplementation((fnName: string) => {
    if (fnName === 'delete_shift_series') {
      return Promise.resolve({
        data: [{ deleted_count: deletedCount, locked_count: lockedCount }],
        error,
      });
    }
    if (fnName === 'update_shift_series') {
      return Promise.resolve({
        data: [{ updated_count: deletedCount, locked_count: lockedCount }],
        error,
      });
    }
    if (fnName === 'get_shift_series_info') {
      return Promise.resolve({
        data: [{ series_count: deletedCount + lockedCount, locked_count: lockedCount }],
        error,
      });
    }
    return Promise.resolve({ data: null, error: new Error('Unknown RPC function') });
  });

  // Mock from() for 'this' scope (single shift delete/update)
  mockSupabase.from.mockImplementation(() => ({
    delete: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          select: vi.fn().mockResolvedValue({ data: deletedIds, error }),
        }),
      }),
    }),
    update: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          select: vi.fn().mockResolvedValue({ data: deletedIds, error }),
        }),
      }),
    }),
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({ data: { locked: false, is_published: false }, error: null }),
      }),
    }),
  }));
};

describe('useDeleteShiftSeries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Scope: this', () => {
    it('should delete only the target shift when scope is "this"', async () => {
      setupMockForScope('this', 0, 1);

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ id: 'target-shift', locked: false });

      await result.current.mutateAsync({
        shift,
        scope: 'this',
        restaurantId: 'rest-123',
      });

      expect(mockSupabase.from).toHaveBeenCalledWith('shifts');
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Shifts deleted',
        })
      );
    });

    it('should allow deleting locked shift with scope "this"', async () => {
      setupMockForScope('this');

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const lockedShift = createMockShift({ id: 'locked-shift', locked: true });

      const outcome = await result.current.mutateAsync({
        shift: lockedShift,
        scope: 'this',
        restaurantId: 'rest-123',
      });

      expect(outcome.deletedCount).toBe(1);
      expect(outcome.lockedCount).toBe(0);
    });
  });

  describe('Scope: this — change-log key', () => {
    it('returns the exact change-log key from the deleted row updated_at', async () => {
      const deleteSelect = vi.fn().mockResolvedValue({
        data: [{ id: 'target-shift', updated_at: '2026-11-28T10:00:00.111111+00:00' }],
        error: null,
      });
      mockSupabase.from.mockImplementation(() => ({
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ select: deleteSelect }),
          }),
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const outcome = await result.current.mutateAsync({
        shift: createMockShift({ id: 'target-shift' }),
        scope: 'this',
        restaurantId: 'rest-123',
      });

      expect(deleteSelect).toHaveBeenCalledWith('id, updated_at');
      expect(outcome.changeLogKey).toEqual({
        changeType: 'deleted',
        priorUpdatedAt: '2026-11-28T10:00:00.111111+00:00',
      });
    });

    it('returns no change-log key for an RPC scope', async () => {
      setupMockForScope('all', 0, 3);

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const outcome = await result.current.mutateAsync({
        shift: createMockShift({ id: 'target-shift' }),
        scope: 'all',
        restaurantId: 'rest-123',
      });

      expect(outcome.changeLogKey).toBeUndefined();
    });
  });

  describe('Scope: following', () => {
    it('should delete following shifts and report locked count', async () => {
      setupMockForScope('following', 2, 3);

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({
        id: 'parent-shift',
        is_recurring: true,
        recurrence_parent_id: null,
      });

      const response = await result.current.mutateAsync({
        shift,
        scope: 'following',
        restaurantId: 'rest-123',
      });

      expect(response.deletedCount).toBe(3);
      expect(response.lockedCount).toBe(2);
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Shifts deleted',
          description: expect.stringContaining('3 shifts deleted'),
        })
      );
    });
  });

  describe('Scope: all', () => {
    it('should delete all unlocked shifts in series', async () => {
      setupMockForScope('all', 1, 5);

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({
        id: 'child-shift',
        is_recurring: true,
        recurrence_parent_id: 'parent-id',
      });

      const response = await result.current.mutateAsync({
        shift,
        scope: 'all',
        restaurantId: 'rest-123',
      });

      expect(response.deletedCount).toBe(5);
      expect(response.lockedCount).toBe(1);
    });
  });

  describe('allowPublished', () => {
    it('allowPublished: true maps to p_include_locked: true on the RPC', async () => {
      let capturedParams: Record<string, unknown> | null = null;
      mockSupabase.rpc.mockImplementation((fnName: string, params: Record<string, unknown>) => {
        if (fnName === 'delete_shift_series') {
          capturedParams = params;
          return Promise.resolve({ data: [{ deleted_count: 2, locked_count: 0 }], error: null });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ is_recurring: true, recurrence_parent_id: null });

      await result.current.mutateAsync({
        shift,
        scope: 'all',
        restaurantId: 'rest-123',
        allowPublished: true,
      });

      expect(capturedParams).not.toBeNull();
      expect(capturedParams?.p_include_locked).toBe(true);
    });

    it('allowPublished absent maps to p_include_locked: false (unchanged)', async () => {
      let capturedParams: Record<string, unknown> | null = null;
      mockSupabase.rpc.mockImplementation((fnName: string, params: Record<string, unknown>) => {
        if (fnName === 'delete_shift_series') {
          capturedParams = params;
          return Promise.resolve({ data: [{ deleted_count: 2, locked_count: 1 }], error: null });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ is_recurring: true, recurrence_parent_id: null });

      await result.current.mutateAsync({
        shift,
        scope: 'all',
        restaurantId: 'rest-123',
      });

      expect(capturedParams).not.toBeNull();
      expect(capturedParams?.p_include_locked).toBe(false);
    });
  });

  describe('Error Handling', () => {
    it('should handle Supabase error and show destructive toast', async () => {
      const dbError = { message: 'Database error' };
      mockSupabase.from.mockImplementation(() => ({
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ error: dbError }),
          }),
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ locked: false });

      await expect(
        result.current.mutateAsync({
          shift,
          scope: 'this',
          restaurantId: 'rest-123',
        })
      ).rejects.toThrow();

      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'destructive',
        })
      );
    });
  });
});

describe('useUpdateShiftSeries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Scope: this', () => {
    it('should update only the target shift and detach from series', async () => {
      const updatedShift = { id: 'target-shift' };
      mockSupabase.from.mockImplementation(() => ({
        update: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              select: vi.fn().mockResolvedValue({ data: [updatedShift], error: null }),
            }),
          }),
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ id: 'target-shift', locked: false });

      const response = await result.current.mutateAsync({
        shift,
        scope: 'this',
        updates: { position: 'Cook' },
        restaurantId: 'rest-123',
      });

      expect(response.updatedCount).toBe(1);
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Shifts updated',
        })
      );
    });

    it('returns the exact change-log key from the updated row for scope "this"', async () => {
      mockSupabase.from.mockImplementation(() => ({
        update: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              select: vi.fn().mockResolvedValue({
                data: [{ id: 'target-shift', updated_at: '2026-11-28T10:00:00.111111+00:00' }],
                error: null,
              }),
            }),
          }),
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });
      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const response = await result.current.mutateAsync({
        shift: createMockShift({ id: 'target-shift', locked: false }),
        scope: 'this',
        updates: { position: 'Cook' },
        restaurantId: 'rest-123',
      });

      expect(response.changeLogKey).toEqual({
        changeType: 'updated',
        updatedAt: '2026-11-28T10:00:00.111111+00:00',
      });
    });

    it('should throw error when trying to update locked shift with scope "this"', async () => {
      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const lockedShift = createMockShift({ id: 'locked-shift', locked: true });

      await expect(
        result.current.mutateAsync({
          shift: lockedShift,
          scope: 'this',
          updates: { position: 'Cook' },
          restaurantId: 'rest-123',
        })
      ).rejects.toThrow('Cannot update a locked shift');
    });

    it('allowPublished: true skips the lock throw for scope "this"', async () => {
      const updatedShift = { id: 'locked-shift' };
      mockSupabase.from.mockImplementation(() => ({
        update: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              select: vi.fn().mockResolvedValue({ data: [updatedShift], error: null }),
            }),
          }),
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const lockedShift = createMockShift({ id: 'locked-shift', locked: true });

      const response = await result.current.mutateAsync({
        shift: lockedShift,
        scope: 'this',
        updates: { position: 'Cook' },
        restaurantId: 'rest-123',
        allowPublished: true,
      });

      expect(response.updatedCount).toBe(1);
    });

    it('should include time changes for scope "this"', async () => {
      const updatedShift = { id: 'target-shift' };
      let capturedUpdate: Record<string, unknown> | null = null;

      mockSupabase.from.mockImplementation(() => ({
        update: vi.fn().mockImplementation((updates: Record<string, unknown>) => {
          capturedUpdate = updates;
          return {
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockResolvedValue({ data: [updatedShift], error: null }),
              }),
            }),
          };
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ id: 'target-shift', locked: false });

      await result.current.mutateAsync({
        shift,
        scope: 'this',
        updates: {
          start_time: '2026-01-10T10:00:00Z',
          end_time: '2026-01-10T18:00:00Z',
        },
        restaurantId: 'rest-123',
      });

      expect(capturedUpdate).toMatchObject({
        start_time: '2026-01-10T10:00:00Z',
        end_time: '2026-01-10T18:00:00Z',
        recurrence_parent_id: null,
        is_recurring: false,
      });
    });
  });

  describe('Scope: following', () => {
    it('should update following shifts and report locked count', async () => {
      setupMockForScope('following', 1, 4);

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({
        id: 'parent-shift',
        is_recurring: true,
        recurrence_parent_id: null,
      });

      const response = await result.current.mutateAsync({
        shift,
        scope: 'following',
        updates: { position: 'Host' },
        restaurantId: 'rest-123',
      });

      expect(response.updatedCount).toBe(4);
      expect(response.lockedCount).toBe(1);
    });

    it('should NOT include time changes for scope "following"', async () => {
      let capturedParams: Record<string, unknown> | null = null;

      mockSupabase.rpc.mockImplementation((fnName: string, params: Record<string, unknown>) => {
        if (fnName === 'update_shift_series') {
          capturedParams = params;
          return Promise.resolve({
            data: [{ updated_count: 1, locked_count: 0 }],
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ locked: false });

      await result.current.mutateAsync({
        shift,
        scope: 'following',
        updates: {
          position: 'Host',
          start_time: '2026-01-10T10:00:00Z', // Should be excluded
          end_time: '2026-01-10T18:00:00Z', // Should be excluded
        },
        restaurantId: 'rest-123',
      });

      expect(capturedParams).not.toBeNull();
      const p_updates = capturedParams?.p_updates as Record<string, unknown>;
      expect(p_updates).toMatchObject({ position: 'Host' });
      expect(p_updates).not.toHaveProperty('start_time');
      expect(p_updates).not.toHaveProperty('end_time');
    });
  });

  describe('Scope: all', () => {
    it('should update all unlocked shifts in series', async () => {
      setupMockForScope('all', 2, 6);

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({
        id: 'child-shift',
        is_recurring: true,
        recurrence_parent_id: 'parent-id',
      });

      const response = await result.current.mutateAsync({
        shift,
        scope: 'all',
        updates: { notes: 'Updated note' },
        restaurantId: 'rest-123',
      });

      expect(response.updatedCount).toBe(6);
      expect(response.lockedCount).toBe(2);
    });
  });

  describe('allowPublished', () => {
    it('allowPublished: true maps to p_include_locked: true on the RPC', async () => {
      let capturedParams: Record<string, unknown> | null = null;
      mockSupabase.rpc.mockImplementation((fnName: string, params: Record<string, unknown>) => {
        if (fnName === 'update_shift_series') {
          capturedParams = params;
          return Promise.resolve({ data: [{ updated_count: 3, locked_count: 0 }], error: null });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ is_recurring: true, recurrence_parent_id: null, locked: true });

      await result.current.mutateAsync({
        shift,
        scope: 'all',
        updates: { position: 'Host' },
        restaurantId: 'rest-123',
        allowPublished: true,
      });

      expect(capturedParams).not.toBeNull();
      expect(capturedParams?.p_include_locked).toBe(true);
    });

    it('allowPublished absent maps to p_include_locked: false (unchanged)', async () => {
      let capturedParams: Record<string, unknown> | null = null;
      mockSupabase.rpc.mockImplementation((fnName: string, params: Record<string, unknown>) => {
        if (fnName === 'update_shift_series') {
          capturedParams = params;
          return Promise.resolve({ data: [{ updated_count: 2, locked_count: 1 }], error: null });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ is_recurring: true, recurrence_parent_id: null });

      await result.current.mutateAsync({
        shift,
        scope: 'all',
        updates: { position: 'Host' },
        restaurantId: 'rest-123',
      });

      expect(capturedParams).not.toBeNull();
      expect(capturedParams?.p_include_locked).toBe(false);
    });
  });

  describe('Error Handling', () => {
    it('should handle Supabase error and show destructive toast', async () => {
      mockSupabase.from.mockImplementation(() => ({
        update: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              select: vi.fn().mockResolvedValue({ data: null, error: new Error('Update failed') }),
            }),
          }),
        }),
      }));

      const { Wrapper } = createWrapper();
      const { result } = renderHook(() => useUpdateShiftSeries(), { wrapper: Wrapper });

      await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

      const shift = createMockShift({ locked: false });

      await expect(
        result.current.mutateAsync({
          shift,
          scope: 'this',
          updates: { position: 'Cook' },
          restaurantId: 'rest-123',
        })
      ).rejects.toThrow('Update failed');

      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'destructive',
        })
      );
    });
  });
});

describe('useSeriesInfo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should fetch series info for recurring shift', async () => {
    mockSupabase.rpc.mockResolvedValue({
      data: [{ series_count: 5, locked_count: 2 }],
      error: null,
    });

    const { Wrapper } = createWrapper();
    const shift = createMockShift({ is_recurring: true });

    const { result } = renderHook(() => useSeriesInfo(shift, 'rest-123'), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.seriesCount).toBe(5);
    expect(result.current.lockedCount).toBe(2);
    expect(mockSupabase.rpc).toHaveBeenCalledWith('get_shift_series_info', expect.any(Object));
  });

  it('should return zeros for null shift', async () => {
    const { Wrapper } = createWrapper();

    const { result } = renderHook(() => useSeriesInfo(null, 'rest-123'), { wrapper: Wrapper });

    expect(result.current.seriesCount).toBe(0);
    expect(result.current.lockedCount).toBe(0);
    expect(result.current.loading).toBe(false);
  });

  it('should return zeros for null restaurantId', async () => {
    const { Wrapper } = createWrapper();
    const shift = createMockShift({ is_recurring: true });

    const { result } = renderHook(() => useSeriesInfo(shift, null), { wrapper: Wrapper });

    expect(result.current.seriesCount).toBe(0);
    expect(result.current.lockedCount).toBe(0);
  });

  it('should not fetch for non-recurring shift', async () => {
    const { Wrapper } = createWrapper();
    const shift = createMockShift({ is_recurring: false });

    const { result } = renderHook(() => useSeriesInfo(shift, 'rest-123'), { wrapper: Wrapper });

    expect(result.current.seriesCount).toBe(0);
    expect(result.current.loading).toBe(false);
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });
});

describe('Toast Messages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should show singular message for 1 shift deleted', async () => {
    setupMockForScope('this', 0, 1);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

    await result.current.mutateAsync({
      shift: createMockShift({ locked: false }),
      scope: 'this',
      restaurantId: 'rest-123',
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringContaining('1 shift deleted'),
      })
    );
  });

  it('should show plural message for multiple shifts deleted', async () => {
    setupMockForScope('all', 0, 3);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

    await result.current.mutateAsync({
      shift: createMockShift(),
      scope: 'all',
      restaurantId: 'rest-123',
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringContaining('3 shifts deleted'),
      })
    );
  });

  it('should include locked count in message when shifts are preserved', async () => {
    setupMockForScope('all', 2, 3);

    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useDeleteShiftSeries(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.mutateAsync).toBeDefined());

    await result.current.mutateAsync({
      shift: createMockShift(),
      scope: 'all',
      restaurantId: 'rest-123',
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringMatching(/2.*locked.*preserved/i),
      })
    );
  });
});
