import { Link } from 'react-router-dom';

import { AttentionList } from '@/components/accounting-guide/AttentionList';
import { NoAccess } from '@/components/accounting-guide/NoAccess';
import { PageDirectory } from '@/components/accounting-guide/PageDirectory';
import { SectionError } from '@/components/accounting-guide/SectionError';
import { SetupChecklist } from '@/components/accounting-guide/SetupChecklist';
import { HELP_TEXT } from '@/components/accounting-guide/styles';
import { PageHeader } from '@/components/PageHeader';
import { Skeleton } from '@/components/ui/skeleton';

import { Calculator } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useAccountingAttention, useAccountingPages, useAccountingSetup } from '@/hooks/useAccountingGuide';
import { usePermissions } from '@/hooks/usePermissions';
import { useSubscription } from '@/hooks/useSubscription';

import { attentionItems, guideProgress, guideSteps } from '@/lib/accounting/setupSteps';

function LoadingSections() {
  return (
    <div className="space-y-3" role="status" aria-label="The state of your books loads">
      <Skeleton className="h-10 w-64 rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}

/** The start of accounting: the setup, the work of this month and all pages. */
export default function Accounting() {
  const { selectedRestaurant, loading } = useRestaurantContext();
  const { role, hasCapability } = usePermissions();
  const { hasFeature } = useSubscription();
  const { groups, canOpen, canOpenHome } = useAccountingPages();
  const setup = useAccountingSetup({ eachVisit: true });
  const attention = useAccountingAttention();

  if (loading) return <div className="p-4 md:p-8"><LoadingSections /></div>;
  if (!selectedRestaurant) return <p className="p-6 text-[14px] text-muted-foreground">Select a restaurant to see its accounting.</p>;
  if (!canOpenHome) return <NoAccess title="You cannot open Accounting." text="This page needs access to the bank transactions. Ask the owner." />;

  const access = { role, hasCapability, hasFeature, canOpen };
  const steps = setup.data ? guideSteps(setup.data, access) : [];
  const items = attention.data ? attentionItems(attention.data, access) : [];
  // Work that waits comes first. A new store has none, so it sees the setup first.
  const isWorkFirst = items.length > 0 || guideProgress(steps).isComplete;

  const setupSection = setup.data
    ? <SetupChecklist key="setup" steps={steps} />
    : setup.error && <SectionError key="setup" text="The setup steps did not load." error={setup.error} onRetry={() => setup.refetch()} />;
  const attentionSection = attention.data
    ? <AttentionList key="attention" items={items} />
    : attention.error && <SectionError key="attention" text="The work of this month did not load." error={attention.error} onRetry={() => attention.refetch()} />;

  return (
    <div className="space-y-8 p-4 md:p-8">
      <PageHeader
        icon={Calculator}
        iconVariant="blue"
        title="Accounting"
        restaurantName={selectedRestaurant.restaurant?.name}
        subtitle="Set up your books one time. Then see here what needs you each month."
      />
      {/* The order depends on both answers, so nothing moves after the first draw. */}
      {setup.isLoading || attention.isLoading
        ? <LoadingSections />
        : <>{isWorkFirst ? [attentionSection, setupSection] : [setupSection, attentionSection]}</>}
      <PageDirectory groups={groups} />
      <p className={HELP_TEXT}>
        New to this?{' '}
        <Link to="/help/accounting-start" className="font-medium text-foreground underline underline-offset-2">Read how accounting works here</Link>.
      </p>
    </div>
  );
}
