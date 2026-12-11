import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

// `2026-12-11T03:00:00Z` is a fixed UTC instant. The UTC day is 2026-12-11.
// In America/Los_Angeles (PST, -8) the local day is 2026-12-10.
// The hook must use the restaurant day, not the UTC day.
const INSTANT = '2026-12-11T03:00:00Z';

const mockRestaurantContext = vi.hoisted(() => ({
  selectedRestaurant: null as { restaurant: { timezone?: string | null } } | null,
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => mockRestaurantContext,
}));

import { useExpenseDateCheck } from '@/hooks/useExpenseDateCheck';

describe('useExpenseDateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(INSTANT));
    mockRestaurantContext.selectedRestaurant = {
      restaurant: { timezone: 'America/Los_Angeles' },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flags the UTC day as a future date in a zone behind UTC', () => {
    const { result } = renderHook(() => useExpenseDateCheck('2026-12-11'));
    expect(result.current.level).toBe('note');
    expect(result.current.kind).toBe('future');
    expect(result.current.ageDays).toBe(-1);
  });

  it('accepts the restaurant local day as today', () => {
    const { result } = renderHook(() => useExpenseDateCheck('2026-12-10'));
    expect(result.current).toEqual({ level: 'ok', kind: null, ageDays: 0, suggestedDate: null });
  });

  it('uses the restaurant day in a zone ahead of UTC', () => {
    // Pacific/Auckland (NZDT, +13): 2026-12-11 16:00 local.
    mockRestaurantContext.selectedRestaurant = { restaurant: { timezone: 'Pacific/Auckland' } };
    const { result } = renderHook(() => useExpenseDateCheck('2026-12-11'));
    expect(result.current.ageDays).toBe(0);
    expect(result.current.level).toBe('ok');
  });

  it('returns ok for an empty date', () => {
    const { result } = renderHook(() => useExpenseDateCheck(''));
    expect(result.current).toEqual({ level: 'ok', kind: null, ageDays: null, suggestedDate: null });
  });

  it('falls back to the default zone when the restaurant has no zone', () => {
    // DEFAULT_TIMEZONE is America/Chicago (CST, -6): 2026-12-10 21:00 local.
    mockRestaurantContext.selectedRestaurant = null;
    const { result } = renderHook(() => useExpenseDateCheck('2026-12-10'));
    expect(result.current.ageDays).toBe(0);
  });
});
