import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGetUser, mockFrom, mockSingle, mockEq } = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockFrom: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: mockGetUser },
    from: mockFrom,
  },
}));

import { debugRecipeCreationRLS } from '@/utils/debugRLS';

/** The query chain: from().select().eq().eq().single(). */
function stubUserRestaurantQuery(result: { data: unknown; error: unknown }) {
  const chain = { select: () => chain, eq: mockEq, single: mockSingle };
  mockEq.mockImplementation(() => chain);
  mockSingle.mockResolvedValue(result);
  mockFrom.mockReturnValue(chain);
}

describe('debugRecipeCreationRLS', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockGetUser.mockReset();
    mockFrom.mockReset();
    mockSingle.mockReset();
    mockEq.mockReset();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs the error and resolves when the auth call throws', async () => {
    const failure = new Error('network down');
    mockGetUser.mockRejectedValue(failure);

    await expect(debugRecipeCreationRLS('rest-1')).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith('Debug error:', failure);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('stops when no user is signed in', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    await debugRecipeCreationRLS('rest-1');

    expect(logSpy).toHaveBeenCalledWith('❌ No authenticated user');
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('reports a role that cannot create recipes', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });
    stubUserRestaurantQuery({ data: { role: 'staff' }, error: null });

    await debugRecipeCreationRLS('rest-1');

    expect(mockFrom).toHaveBeenCalledWith('user_restaurants');
    expect(mockEq).toHaveBeenCalledWith('user_id', 'user-1');
    expect(mockEq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(logSpy).toHaveBeenCalledWith('❌ Insufficient role:', 'staff');
  });

  it('accepts a manager role', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });
    stubUserRestaurantQuery({ data: { role: 'manager' }, error: null });

    await debugRecipeCreationRLS('rest-1');

    expect(logSpy).toHaveBeenCalledWith('✅ User has valid role for recipe creation');
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
