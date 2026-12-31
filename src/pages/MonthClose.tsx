import { Link } from 'react-router-dom';

import { NoAccess } from '@/components/accounting-guide/NoAccess';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { MonthClosePanel } from '@/components/banking/MonthClosePanel';
import { PageHeader } from '@/components/PageHeader';
import { FeatureGate } from '@/components/subscription';
import { Skeleton } from '@/components/ui/skeleton';

import { Lock } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';

export default function MonthClose() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasAllCapabilities, isResolved } = usePermissions();
  const restaurantId = selectedRestaurant?.restaurant_id;

  if (!isResolved) return <div className="p-6"><Skeleton className="h-56 w-full rounded-xl" /></div>;
  if (!restaurantId) return <p className="p-6 text-[14px] text-muted-foreground">Select a restaurant to close its months.</p>;
  if (!hasAllCapabilities(['view:banking', 'view:transactions'])) {
    return <NoAccess title="You cannot open Month Close." text="This page needs access to the banks and the bank transactions." />;
  }

  return (
    <FeatureGate featureKey="banking">
      <div className="space-y-6 p-4 md:p-8">
        <PageHeader
          icon={Lock}
          iconVariant="blue"
          title="Month Close"
          restaurantName={selectedRestaurant.restaurant?.name}
          subtitle="Check a finished month, then lock it."
        />
        <PagePurpose page="/banking/month-close" />
        <p className="text-[13px] text-muted-foreground">
          First,{' '}
          <Link to="/banking/reconcile" className="font-medium text-foreground underline underline-offset-2">reconcile each bank account</Link>{' '}
          with its statement. Then select <strong>Review</strong> next to the month.
        </p>
        {/* The key drops an open form when the restaurant changes. */}
        <MonthClosePanel key={restaurantId} />
      </div>
    </FeatureGate>
  );
}
