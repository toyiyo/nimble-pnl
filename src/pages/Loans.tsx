import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import { NoAccess } from '@/components/accounting-guide/NoAccess';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { LoansPanel } from '@/components/loans/LoansPanel';
import { PageHeader } from '@/components/PageHeader';
import { FeatureGate } from '@/components/subscription';
import { Skeleton } from '@/components/ui/skeleton';

import { Landmark } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';

export default function Loans() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability, hasAllCapabilities, isResolved } = usePermissions();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const [params, setParams] = useSearchParams();
  const lineId = params.get('line');
  const opensForm = params.get('add') === '1';
  const start = useMemo(() => (lineId || opensForm ? { lineId } : null), [lineId, opensForm]);
  const clearStart = useCallback(() => {
    setParams((current) => {
      const updated = new URLSearchParams(current);
      updated.delete('line');
      updated.delete('add');
      return updated;
    }, { replace: true });
  }, [setParams]);

  if (!isResolved) return <div className="p-6"><Skeleton className="h-56 w-full rounded-xl" /></div>;
  if (!restaurantId) return <p className="p-6 text-[14px] text-muted-foreground">Select a restaurant to see its loans.</p>;
  if (!hasAllCapabilities(['view:transactions', 'view:assets'])) {
    return <NoAccess title="You cannot open Loans." text="This page needs access to the bank transactions and the equipment." />;
  }

  return (
    <FeatureGate featureKey="assets">
      <div className="space-y-6 p-4 md:p-8">
        <PageHeader
          icon={Landmark}
          iconVariant="blue"
          title="Loans"
          restaurantName={selectedRestaurant.restaurant?.name}
          subtitle="Record each loan one time. The app splits its payments."
        />
        <PagePurpose page="/loans" />
        <LoansPanel
          key={restaurantId} restaurantId={restaurantId} canEdit={hasCapability('edit:transactions')}
          start={start} onStarted={clearStart}
        />
      </div>
    </FeatureGate>
  );
}
