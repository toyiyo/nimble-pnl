import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CommissionSetup } from '@/components/commissions/CommissionSetup';
import { ItemsTab } from '@/components/commissions/ItemsTab';
import { PayoutsTab } from '@/components/commissions/PayoutsTab';
import { PeopleTab } from '@/components/commissions/PeopleTab';

import { AlertCircle, ArrowLeft, BadgeDollarSign } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useCommissionLines, useCommissionRules } from '@/hooks/useCommissions';

import { toDateOnlyString } from '@/lib/dateOnly';
import { toBusinessDay } from '@/lib/restaurantClock';
import {
  parseCommissionsTab,
  resolveCommissionsView,
  type CommissionsTab,
  type CommissionsView,
} from '@/lib/commissions/commissionsPageState';
import { parsePayrollPeriodParams, payrollPeriodToParams, type PayrollPeriod } from '@/utils/payrollPeriodParams';

const TAB_LABELS: Record<CommissionsTab, string> = {
  payouts: 'Payouts',
  items: 'Items',
  people: 'People',
};

const TAB_TRIGGER_CLASS =
  'relative px-0 py-3 mr-6 text-[14px] font-medium text-muted-foreground data-[state=active]:text-foreground data-[state=active]:shadow-none bg-transparent border-0 rounded-none after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-foreground after:scale-x-0 data-[state=active]:after:scale-x-100 after:transition-transform';

/** The text for each state that shows one message (D9 table). */
const MESSAGES: Partial<Record<CommissionsView, string>> = {
  'no-access': 'You do not have access to commissions.',
  'no-pos':
    'Commissions need a POS that tells us who sold each item. Focus does this today. More POS systems come later.',
  'no-item-feed':
    'Your Focus connection sends daily totals only. Commissions need item sales. Contact support to turn on the item feed.',
  'not-set-up': 'Commissions are not set up. Ask an owner or manager to set them up.',
};

function MessagePanel({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="rounded-xl border border-border/40 bg-muted/30 p-6">
      <p className="text-[14px] text-foreground">{children}</p>
    </div>
  );
}

function SectionSkeletons() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading commissions">
      <Skeleton className="h-10 w-full rounded-lg" />
      <Skeleton className="h-32 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  );
}

const Commissions = () => {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const { hasCapability, isResolved } = usePermissions();
  const canView = isResolved && hasCapability('view:payroll');
  const canEdit = isResolved && hasCapability('edit:payroll');

  // The tab and the pay period are in the URL (D9, F32).
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseCommissionsTab(searchParams.get('tab'));
  const period = parsePayrollPeriodParams(searchParams);
  const start = toDateOnlyString(period.start);
  const end = toDateOnlyString(period.end);
  const payrollHref = `/payroll?${payrollPeriodToParams(period).toString()}`;
  // The rule dialog dates default to the restaurant business date of today (D9).
  const today = toBusinessDay(new Date(), selectedRestaurant?.restaurant?.timezone ?? '');

  const handleTabChange = (value: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', parseCommissionsTab(value));
        return next;
      },
      { replace: true },
    );
  };

  const handlePeriodChange = (next: PayrollPeriod) => {
    setSearchParams((prev) => payrollPeriodToParams(next, prev), { replace: true });
  };

  // No read runs without view rights.
  const dataRestaurantId = canView ? restaurantId : undefined;
  const rulesQuery = useCommissionRules(dataRestaurantId);
  const linesQuery = useCommissionLines(dataRestaurantId, start, end);

  const loadError = rulesQuery.error ?? linesQuery.error;
  const view = resolveCommissionsView({
    permissionsResolved: isResolved,
    canView,
    canEdit,
    isLoading: !restaurantId || rulesQuery.isLoading || linesQuery.isLoading,
    error: loadError,
    focusConnected: linesQuery.data?.focus_connected ?? false,
    toastConnected: linesQuery.data?.toast_connected ?? false,
    focusItemFeed: linesQuery.data?.focus_item_feed ?? false,
    hasRules: (rulesQuery.data?.length ?? 0) > 0,
  });

  const handleRetry = () => {
    void rulesQuery.refetch();
    void linesQuery.refetch();
  };

  const errorText = loadError instanceof Error ? loadError.message : 'The commissions could not load.';

  let body: ReactNode;
  if (view === 'loading') {
    body = <SectionSkeletons />;
  } else if (view === 'error') {
    body = (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-destructive" aria-hidden="true" />
          <p className="text-[14px] text-foreground">{errorText}</p>
        </div>
        <Button
          variant="outline"
          onClick={handleRetry}
          className="h-9 px-4 rounded-lg text-[13px] font-medium"
        >
          Try again
        </Button>
      </div>
    );
  } else if (view === 'setup') {
    body = <CommissionSetup
        restaurantId={dataRestaurantId}
        timeZone={selectedRestaurant?.restaurant?.timezone}
        canEdit={canEdit}
      />;
  } else if (view === 'tabs' || view === 'tabs-read-only') {
    body = (
      <div className="space-y-4">
        {view === 'tabs-read-only' && (
          <p className="text-[13px] text-muted-foreground">
            Ask an owner or manager to change commissions.
          </p>
        )}
        <Tabs value={tab} onValueChange={handleTabChange} className="w-full">
          <div className="border-b border-border/40 mb-6">
            <TabsList className="h-auto p-0 bg-transparent border-0 gap-0">
              {(Object.keys(TAB_LABELS) as CommissionsTab[]).map((value) => (
                <TabsTrigger key={value} value={value} className={TAB_TRIGGER_CLASS}>
                  {TAB_LABELS[value]}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value="payouts" className="mt-0">
            <PayoutsTab
              restaurantId={dataRestaurantId}
              period={period}
              onPeriodChange={handlePeriodChange}
              data={linesQuery.data}
              onMatchNames={() => handleTabChange('people')}
            />
          </TabsContent>
          <TabsContent value="items" className="mt-0">
            <ItemsTab
              restaurantId={dataRestaurantId}
              rules={rulesQuery.data ?? []}
              periodLines={linesQuery.data?.lines}
              today={today}
              canEdit={canEdit}
            />
          </TabsContent>
          <TabsContent value="people" className="mt-0">
            <PeopleTab restaurantId={dataRestaurantId} today={today} periodStart={start} canEdit={canEdit} />
          </TabsContent>
        </Tabs>
      </div>
    );
  } else {
    body = <MessagePanel>{MESSAGES[view]}</MessagePanel>;
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <Link
        to={payrollHref}
        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Payroll
      </Link>

      <header className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
          <BadgeDollarSign className="h-5 w-5 text-foreground" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-[17px] font-semibold text-foreground">Commissions</h1>
          <p className="text-[13px] text-muted-foreground mt-0.5">
            Pay your team for the items they sell.
          </p>
        </div>
      </header>

      {/* A new restaurant mounts a new body, so no draft of the last restaurant stays. */}
      <div key={dataRestaurantId ?? 'none'}>{body}</div>
    </div>
  );
};

export default Commissions;
