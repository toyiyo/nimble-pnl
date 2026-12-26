/**
 * Shared vi.mock module for '@/hooks/useTradePickupFindings'.
 *
 * The real hook runs through React Query. Component tests render without
 * a QueryClientProvider, so they stub it with no findings. Use it as:
 *
 *   vi.mock('@/hooks/useTradePickupFindings', () => import('../helpers/mockTradePickupFindings'));
 */
import { vi } from 'vitest';

// The real module is mocked, so read the pure helpers from the actual one.
const actual = await vi.importActual<typeof import('@/hooks/useTradePickupFindings')>(
  '@/hooks/useTradePickupFindings',
);

export const { PICKUP_FINDINGS_MAX_IDS, soonestTradeIds } = actual;

const NO_FINDINGS = Object.freeze({});

export const useTradePickupFindings = () => ({
  findings: NO_FINDINGS,
  isLoading: false,
  error: null,
  hasData: true,
  refetch: () => Promise.resolve(),
});
