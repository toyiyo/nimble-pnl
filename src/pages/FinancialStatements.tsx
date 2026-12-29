import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import type { UserRestaurant } from '@/hooks/useRestaurants';
import { RestaurantSelector } from '@/components/RestaurantSelector';
import { MetricIcon } from '@/components/MetricIcon';
import { FileText, Calendar, RefreshCw, AlertCircle } from 'lucide-react';
import { IncomeStatement } from '@/components/financial-statements/IncomeStatement';
import { BalanceSheet } from '@/components/financial-statements/BalanceSheet';
import { CashFlowStatement } from '@/components/financial-statements/CashFlowStatement';
import { TrialBalance } from '@/components/financial-statements/TrialBalance';
import { SegmentEntryLine } from '@/components/ledger-segments/SegmentEntryLine';
import { SegmentSetupDialog } from '@/components/ledger-segments/SegmentSetupDialog';
import { SegmentStatement } from '@/components/ledger-segments/SegmentStatement';
import { LedgerCheckDialog } from '@/components/accounting/LedgerCheckDialog';
import { OpeningOverlapNotice } from '@/components/journal-entries/OpeningOverlapNotice';
import { OperationsView } from '@/components/financial-statements/OperationsView';
import { DateRangePicker } from '@/components/ui/date-range-picker';
import { useLedgerSegments } from '@/hooks/useLedgerSegments';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useReconcileBalances } from '@/hooks/useReconcileBalances';
import { useReconciliationCheck } from '@/hooks/useReconciliationCheck';
import { tabName, type SetupStepId } from '@/lib/accounting/segmentSetup';
import { monthRange } from '@/lib/reportDates';
import { cn } from '@/lib/utils';

const INCOME_TAB = 'income-statement';
const SEGMENT_TAB = 'by-segment';

const FinancialStatements = () => {
  const { selectedRestaurant, setSelectedRestaurant, restaurants, loading: restaurantsLoading, createRestaurant, canCreateRestaurant } = useRestaurantContext();
  const { tz } = useRestaurantClock();
  const [pickedRange, setDateRange] = useState<{ from: Date; to: Date } | null>(null);
  // The current month of the restaurant, until the user picks a range.
  const dateRange = pickedRange ?? monthRange(tz);
  const { mutate: reconcileBalances, isPending: isReconciling } = useReconcileBalances();
  const { check } = useReconciliationCheck(selectedRestaurant?.restaurant_id);
  const { hasCapability } = usePermissions();
  const { data: segments = [], isSuccess: hasReadSegments, isError: segmentsFailed, refetch: readSegments } =
    useLedgerSegments(selectedRestaurant?.restaurant_id);
  const [pickedTab, setPickedTab] = useState(INCOME_TAB);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupStep, setSetupStep] = useState<SetupStepId | null>(null);
  const setupOpener = useRef<Element | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  // Only a restaurant with names has the tab. A different restaurant can have none.
  const hasSegments = segments.length > 0;
  const tab = pickedTab === SEGMENT_TAB && !hasSegments ? INCOME_TAB : pickedTab;

  const openSetup = (step: SetupStepId | null = null) => {
    setSetupStep(step);
    setupOpener.current = document.activeElement;
    setSetupOpen(true);
  };
  const focusAfterSetup = () => {
    const opener = setupOpener.current;
    if (opener instanceof HTMLElement && opener.isConnected) return opener;
    return tabsRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ?? null;
  };

  const handleRestaurantSelect = (restaurant: UserRestaurant) => {
    setSelectedRestaurant(restaurant);
  };

  if (!selectedRestaurant) {
    return (
      <div className="space-y-6">
        <div className="text-center p-8 rounded-lg bg-gradient-to-br from-primary/5 via-accent/5 to-transparent border border-border/50">
          <MetricIcon icon={FileText} variant="blue" className="mx-auto mb-4" />
          <h2 className="text-2xl md:text-3xl font-bold mb-2">Financial Statements</h2>
          <p className="text-sm md:text-base text-muted-foreground">
            Please select a restaurant to view financial statements
          </p>
        </div>
        <RestaurantSelector 
          selectedRestaurant={selectedRestaurant}
          onSelectRestaurant={handleRestaurantSelect}
          restaurants={restaurants}
          loading={restaurantsLoading}
          canCreateRestaurant={canCreateRestaurant}
            createRestaurant={createRestaurant}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6 md:space-y-8">
      {/* Hero Section */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-primary/10 via-primary/5 to-transparent border border-primary/20 p-8">
        <div className="relative z-10">
          <div className="flex items-center gap-4">
            <MetricIcon icon={FileText} variant="blue" />
            <div>
              <h1 className="text-2xl md:text-3xl font-bold">Financial Statements</h1>
              <p className="text-sm md:text-base text-muted-foreground mt-1">
                View comprehensive financial reports for your restaurant
              </p>
            </div>
          </div>
        </div>
        <div className="absolute top-0 right-0 w-64 h-64 bg-primary/5 rounded-full blur-3xl -z-0" />
        <div className="absolute bottom-0 left-0 w-48 h-48 bg-accent/5 rounded-full blur-3xl -z-0" />
      </div>

      <PagePurpose page="/financial-statements" />

      {/* Date Range Selector */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-col md:flex-row gap-4 items-center justify-between">
            <div className="flex items-center gap-2">
              <Calendar className="h-5 w-5 text-muted-foreground" />
              <span className="font-medium">Report Period</span>
            </div>
            <div className="flex flex-wrap gap-2 items-center w-full md:w-auto">
              <DateRangePicker
                from={dateRange.from}
                to={dateRange.to}
                onSelect={(range) => {
                  if (range?.from && range?.to) {
                    setDateRange({ from: range.from, to: range.to });
                  }
                }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setDateRange(monthRange(tz, -1));
                }}
              >
                Last Month
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setDateRange(monthRange(tz));
                }}
              >
                This Month
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link to="/journal-entries?tab=opening">Opening Balances</Link>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => reconcileBalances(selectedRestaurant.restaurant_id)}
                disabled={isReconciling}
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${isReconciling ? 'animate-spin' : ''}`} />
                Rebuild Balances
              </Button>
              {selectedRestaurant.role === 'owner' && (
                <LedgerCheckDialog restaurantId={selectedRestaurant.restaurant_id} />
              )}
            </div>
          </div>
          
          <OpeningOverlapNotice restaurantId={selectedRestaurant.restaurant_id} />
          {check?.has_violation && (
            <div className="bg-destructive/10 border border-destructive/20 rounded-lg p-4 mt-4">
              <div className="flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-destructive mt-0.5 flex-shrink-0" />
                <div className="flex-1">
                  <h4 className="font-semibold text-destructive mb-1">Opening balance difference</h4>
                  <p className="text-sm text-muted-foreground mb-2">
                    Historical transactions from {new Date(check.earliest_transaction_date || '').toLocaleDateString()} 
                    {' '}were imported after opening balance was set for {new Date(check.boundary_date || '').toLocaleDateString()}.
                    This created a {new Intl.NumberFormat('en-US', { 
                      style: 'currency', 
                      currency: 'USD' 
                    }).format(Math.abs(check.adjustment_needed || 0))} discrepancy.
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Your books do not change automatically. Check these transactions and the opening balance.
                  </p>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Financial Statement Tabs */}
      <Tabs value={tab} onValueChange={setPickedTab} className="space-y-6" ref={tabsRef}>
        <TabsList className={cn('grid h-auto w-full grid-cols-2', hasSegments ? 'md:grid-cols-6' : 'md:grid-cols-5')}>
          <TabsTrigger value={INCOME_TAB}>Income Statement</TabsTrigger>
          {hasSegments && <TabsTrigger value={SEGMENT_TAB}>{tabName(segments)}</TabsTrigger>}
          <TabsTrigger value="balance-sheet">Balance Sheet</TabsTrigger>
          <TabsTrigger value="cash-flow">Cash Flow</TabsTrigger>
          <TabsTrigger value="trial-balance">Trial Balance</TabsTrigger>
          <TabsTrigger value="operations">Operations</TabsTrigger>
        </TabsList>

        <TabsContent value={INCOME_TAB}>
          <IncomeStatement
            restaurantId={selectedRestaurant.restaurant_id}
            dateFrom={dateRange.from}
            dateTo={dateRange.to}
          />
          {!hasSegments && (hasReadSegments || segmentsFailed) && (
            <SegmentEntryLine hasFailed={segmentsFailed} onOpen={() => openSetup()} onRetry={() => readSegments()} />
          )}
        </TabsContent>

        <TabsContent value={SEGMENT_TAB}>
          <SegmentStatement
            key={selectedRestaurant.restaurant_id}
            restaurantId={selectedRestaurant.restaurant_id}
            restaurantName={selectedRestaurant.restaurant.name}
            dateFrom={dateRange.from}
            dateTo={dateRange.to}
            onOpenSetup={openSetup}
          />
        </TabsContent>

        <TabsContent value="balance-sheet">
          <BalanceSheet
            restaurantId={selectedRestaurant.restaurant_id}
            dateFrom={dateRange.from}
            dateTo={dateRange.to}
          />
        </TabsContent>

        <TabsContent value="cash-flow">
          <CashFlowStatement
            restaurantId={selectedRestaurant.restaurant_id}
            dateFrom={dateRange.from}
            dateTo={dateRange.to}
          />
        </TabsContent>

        <TabsContent value="trial-balance">
          <TrialBalance
            restaurantId={selectedRestaurant.restaurant_id}
            dateFrom={dateRange.from}
            dateTo={dateRange.to}
          />
        </TabsContent>

        <TabsContent value="operations">
          <OperationsView
            restaurantId={selectedRestaurant.restaurant_id}
            dateFrom={dateRange.from}
            dateTo={dateRange.to}
          />
        </TabsContent>
      </Tabs>

      {/* Outside the tabs: the first saved name hides the line that opened it. */}
      <SegmentSetupDialog
        key={selectedRestaurant.restaurant_id}
        open={setupOpen}
        openAt={setupStep}
        onOpenChange={setSetupOpen}
        restaurantId={selectedRestaurant.restaurant_id}
        segments={segments}
        canEdit={hasCapability('edit:chart_of_accounts')}
        focusAfterClose={focusAfterSetup}
        onFinish={() => {
          setPickedTab(SEGMENT_TAB);
          setSetupOpen(false);
        }}
      />
    </div>
  );
};

export default FinancialStatements;
