import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileArchive, Lock } from 'lucide-react';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { HistoryTab } from '@/components/tax-package/HistoryTab';
import { LedgerTab } from '@/components/tax-package/LedgerTab';
import { PackageTab } from '@/components/tax-package/PackageTab';
import { inputClass, labelClass } from '@/components/tax-package/shared';
import { ReportsTab } from '@/components/tax-package/ReportsTab';
import { SalesTaxTab } from '@/components/tax-package/SalesTaxTab';
import { TaxLinesTab } from '@/components/tax-package/TaxLinesTab';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useTaxLineDrafts } from '@/hooks/useTaxLineDrafts';
import { hiddenTaxSections, useSaveTaxLine, useTaxPackageDownload, type TaxPeriod } from '@/hooks/useTaxPackage';
import type { TaxSectionKey } from '@/lib/taxPackage/types';

const TABS = [
  ['package', 'Package'], ['reports', 'Reports'], ['ledger', 'Ledger'], ['tax-lines', 'Tax lines'], ['sales-tax', 'Sales tax'], ['history', 'History'],
] as const;

const YEAR_COUNT = 7;

interface TaxPackageTabsProps {
  restaurantId: string;
  canEditLines: boolean;
  canViewTransactions: boolean;
  isOwner: boolean;
  hiddenSections: readonly TaxSectionKey[];
}

function TaxPackageTabs({ restaurantId, canEditLines, canViewTransactions, isOwner, hiddenSections }: TaxPackageTabsProps) {
  const [params, setParams] = useSearchParams();
  const { today } = useRestaurantClock();
  const thisYear = Number(today.slice(0, 4));
  const years = Array.from({ length: YEAR_COUNT }, (_, index) => thisYear - index);
  const requested = Number(params.get('year'));
  // The preparer works on the year that ended.
  const year = years.includes(requested) ? requested : thisYear - 1;
  const period = useMemo<TaxPeriod>(() => ({ start: `${year}-01-01`, end: `${year}-12-31` }), [year]);
  const tabs = TABS.filter(([key]) => key !== 'history' || canViewTransactions);
  const tab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab')! : 'package';

  const drafts = useTaxLineDrafts(useSaveTaxLine(restaurantId));
  const { state: downloadState, download } = useTaxPackageDownload();

  const setParam = (key: string, value: string) => {
    // A tab change deletes the inputs before their blur event.
    void drafts.saveAll();
    setParams((old) => {
      const next = new URLSearchParams(old);
      next.set(key, value);
      return next;
    }, { replace: true });
  };

  return (
    <>
      <div className="w-40 space-y-1.5">
        <Label htmlFor="tax-year" className={labelClass}>Tax year</Label>
        <Select value={String(year)} onValueChange={(value) => setParam('year', value)}>
          <SelectTrigger id="tax-year" className={inputClass}><SelectValue /></SelectTrigger>
          <SelectContent>
            {years.map((option) => <SelectItem key={option} value={String(option)}>{option}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <Tabs value={tab} onValueChange={(value) => setParam('tab', value)} activationMode="manual">
        <TabsList className="h-auto w-full justify-start gap-6 overflow-x-auto rounded-none border-b border-border/40 bg-transparent p-0">
          {tabs.map(([key, label]) => (
            <TabsTrigger
              key={key}
              value={key}
              className="shrink-0 rounded-none border-b-2 border-transparent px-0 py-3 text-[14px] font-medium text-muted-foreground hover:text-foreground data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
            >
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="package" className="mt-5">
          <PackageTab
            restaurantId={restaurantId}
            period={period}
            downloadState={downloadState}
            onDownload={download}
            hiddenSections={hiddenSections}
            canLock={isOwner}
          />
        </TabsContent>
        <TabsContent value="reports" className="mt-5"><ReportsTab restaurantId={restaurantId} period={period} /></TabsContent>
        <TabsContent value="ledger" className="mt-5"><LedgerTab key={year} restaurantId={restaurantId} period={period} /></TabsContent>
        <TabsContent value="tax-lines" className="mt-5">
          <TaxLinesTab restaurantId={restaurantId} period={period} canEdit={canEditLines} drafts={drafts} />
        </TabsContent>
        <TabsContent value="sales-tax" className="mt-5"><SalesTaxTab restaurantId={restaurantId} /></TabsContent>
        {canViewTransactions && <TabsContent value="history" className="mt-5"><HistoryTab restaurantId={restaurantId} /></TabsContent>}
      </Tabs>
    </>
  );
}

export default function TaxPackage() {
  const { selectedRestaurant, loading } = useRestaurantContext();
  const { role, hasCapability, isResolved } = usePermissions();

  function renderBody() {
    if (!isResolved || (!selectedRestaurant && loading)) return <Skeleton className="h-40 w-full rounded-xl" />;
    if (!selectedRestaurant) return <p className="text-[14px] text-muted-foreground">Select a restaurant to see the tax package.</p>;
    if (!hasCapability('view:tax_package') || !hasCapability('view:financial_statements')) {
      return (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <Lock className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <p className="text-[14px] font-medium text-foreground">You do not have access to the tax package</p>
        </div>
      );
    }
    return (
      <TaxPackageTabs
        key={selectedRestaurant.restaurant_id}
        restaurantId={selectedRestaurant.restaurant_id}
        canEditLines={hasCapability('edit:tax_line_map')}
        canViewTransactions={hasCapability('view:transactions')}
        isOwner={role === 'owner'}
        hiddenSections={hiddenTaxSections(hasCapability)}
      />
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 md:p-6">
      <header className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted/50">
          <FileArchive className="h-5 w-5 text-foreground" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-[17px] font-semibold text-foreground">Tax Package</h1>
          <p className="text-[13px] text-muted-foreground">The year-end files, the tax lines and the sales tax worksheet</p>
        </div>
      </header>
      <PagePurpose page="/tax-package" />
      {renderBody()}
    </div>
  );
}
