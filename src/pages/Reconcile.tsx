import { useState } from 'react';
import { Link } from 'react-router-dom';

import { NoAccess } from '@/components/accounting-guide/NoAccess';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { PRIMARY } from '@/components/accounting-guide/styles';
import { EnhancedReconciliationDialog } from '@/components/banking/EnhancedReconciliationDialog';
import { ReconciliationReport } from '@/components/banking/ReconciliationReport';
import { PageHeader } from '@/components/PageHeader';
import { FeatureGate } from '@/components/subscription';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Scale } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';

export default function Reconcile() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability, hasAllCapabilities, isResolved } = usePermissions();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const restaurantId = selectedRestaurant?.restaurant_id;

  if (!isResolved) return <div className="p-6"><Skeleton className="h-56 w-full rounded-xl" /></div>;
  if (!restaurantId) return <p className="p-6 text-[14px] text-muted-foreground">Select a restaurant to reconcile its accounts.</p>;
  if (!hasAllCapabilities(['view:banking', 'view:transactions'])) {
    return <NoAccess title="You cannot open Reconcile." text="This page needs access to the banks and the bank transactions." />;
  }

  return (
    <FeatureGate featureKey="banking">
      <div className="space-y-6 p-4 md:p-8">
        <PageHeader
          icon={Scale}
          iconVariant="blue"
          title="Reconcile"
          restaurantName={selectedRestaurant.restaurant?.name}
          subtitle="Compare your books with the bank statement."
          actions={hasCapability('edit:transactions') && (
            <Button onClick={() => setIsDialogOpen(true)} className={PRIMARY}>Reconcile</Button>
          )}
        />
        <PagePurpose page="/banking/reconcile" />
        <ReconciliationReport showMonthClose={false} />
        <p className="text-[13px] text-muted-foreground">
          After each account agrees with its statement,{' '}
          <Link to="/banking/month-close" className="font-medium text-foreground underline underline-offset-2">close the month</Link>.
        </p>
        <EnhancedReconciliationDialog isOpen={isDialogOpen} onClose={() => setIsDialogOpen(false)} />
      </div>
    </FeatureGate>
  );
}
