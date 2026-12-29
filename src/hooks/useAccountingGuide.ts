import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { ACCOUNTING_GROUP_LABELS, ACCOUNTING_HOME_PATH } from '@/components/AppSidebar.nav.data';
import { getNavigationForRole } from '@/components/AppSidebar.nav';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { supabase } from '@/integrations/supabase/client';

import type { AccountingAttention, AccountingSetup } from '@/lib/accounting/setupSteps';
import { grantMap } from '@/lib/permissions/areas';

/** The accounting pages in the menu of this user. */
export function useAccountingPages() {
  const { selectedRestaurant } = useRestaurantContext();
  const role = selectedRestaurant?.role;
  const roleAreas = selectedRestaurant?.roleRecord?.role_areas;

  const { groups, paths } = useMemo(() => {
    const menu = getNavigationForRole(role, 'admin', roleAreas ? grantMap(roleAreas) : undefined);
    return {
      groups: menu.filter((group) => ACCOUNTING_GROUP_LABELS.includes(group.label)),
      paths: new Set(menu.flatMap((group) => group.items.map((item) => item.path))),
    };
  }, [role, roleAreas]);

  const canOpen = useCallback((path: string) => paths.has(path), [paths]);
  return { groups, canOpen, canOpenHome: paths.has(ACCOUNTING_HOME_PATH) };
}

const FRESH = { staleTime: 30_000, refetchOnWindowFocus: true } as const;
// The user finishes a step on a different page and comes back, so each visit of the home page reads again.
const EACH_VISIT = { ...FRESH, refetchOnMount: 'always' } as const;

/** The restaurant, or undefined when the role cannot read the state of the books. */
function useGuideRestaurant(): string | undefined {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability, isResolved } = usePermissions();
  const { canOpenHome } = useAccountingPages();
  const canRead = isResolved && canOpenHome && hasCapability('view:transactions');
  return canRead ? selectedRestaurant?.restaurant_id : undefined;
}

/** The state of all setup steps, in one request. */
export function useAccountingSetup({ enabled = true, eachVisit = false }: { enabled?: boolean; eachVisit?: boolean } = {}) {
  const restaurantId = useGuideRestaurant();
  return useQuery({
    queryKey: ['accounting-setup', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_accounting_setup', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data as unknown as AccountingSetup;
    },
    enabled: enabled && !!restaurantId,
    ...(eachVisit ? EACH_VISIT : FRESH),
  });
}

/** What waits for a person now, in one request. */
export function useAccountingAttention() {
  const restaurantId = useGuideRestaurant();
  return useQuery({
    queryKey: ['accounting-attention', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_accounting_attention', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data as unknown as AccountingAttention;
    },
    enabled: !!restaurantId,
    ...EACH_VISIT,
  });
}
