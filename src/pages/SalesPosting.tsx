import { useState } from 'react';

import { PageHeader } from '@/components/PageHeader';
import { AccountsTab } from '@/components/sales-posting/AccountsTab';
import { DaysTab } from '@/components/sales-posting/DaysTab';
import { DepositsTab } from '@/components/sales-posting/DepositsTab';
import { GiftCardAccountPanel } from '@/components/sales-posting/GiftCardAccountPanel';
import { ImportCheckTab } from '@/components/sales-posting/ImportCheckTab';
import { SettingsForm } from '@/components/sales-posting/SettingsForm';
import { SourcesPanel } from '@/components/sales-posting/SourcesPanel';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { BookOpenCheck, Loader2, ShieldAlert } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import {
  useCardDepositsToCheck,
  useDepositsCategorizedAsSales,
  useGiftCardAccountPreview,
  useImportCheck,
  usePosSalesDays,
  usePosTenderNames,
  useSalesPostingAccounts,
  useSalesPostingActions,
  useSalesPostingSettings,
  useSalesPostingSources,
} from '@/hooks/useSalesPosting';
import { useToast } from '@/hooks/use-toast';
import { addDaysToDateStr } from '@/lib/restaurantClock';
import { DEPOSIT_STATUS_LABELS, needsAPerson } from '@/lib/salesPostingUi';

const TABS = [
  { id: 'days', label: 'Days' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'deposits', label: 'Deposits' },
  { id: 'imports', label: 'Import check' },
  { id: 'settings', label: 'Settings' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function SalesPosting() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability, isResolved, role } = usePermissions();
  const { today } = useRestaurantClock();
  const { toast } = useToast();
  const [tab, setTab] = useState<TabId>('days');

  const canView = hasCapability('view:transactions');
  const canPost = hasCapability('edit:transactions');
  const canSetUp = hasCapability('edit:chart_of_accounts');
  const restaurantId = canView ? selectedRestaurant?.restaurant_id ?? null : null;

  const settings = useSalesPostingSettings(restaurantId);
  const isOn = Boolean(settings.data);
  const days = usePosSalesDays(restaurantId, isOn);
  const accounts = useSalesPostingAccounts(restaurantId, tab === 'accounts' || !isOn);
  const tenders = usePosTenderNames(restaurantId, tab === 'accounts' || !isOn);
  const deposits = useDepositsCategorizedAsSales(restaurantId, isOn && tab === 'deposits');
  // The database function also accepts only the owner.
  const giftCardAccount = useGiftCardAccountPreview(restaurantId, isOn && tab === 'accounts' && role === 'owner');
  const toCheck = useCardDepositsToCheck(restaurantId, isOn && tab === 'deposits');
  const sources = useSalesPostingSources(restaurantId, isOn && tab === 'settings');
  const imports = useImportCheck(restaurantId, addDaysToDateStr(today, -365), today, isOn && tab === 'imports');
  const actions = useSalesPostingActions(restaurantId);

  if (!isResolved || settings.isLoading) {
    return (
      <div className="p-6 space-y-4">
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (!canView) {
    return (
      <div className="p-6">
        <div className="rounded-xl border border-border/40 bg-muted/30 p-8 text-center max-w-md mx-auto">
          <ShieldAlert className="h-6 w-6 text-muted-foreground mx-auto mb-2" aria-hidden="true" />
          <p className="text-[14px] font-medium text-foreground">You cannot open Sales Posting.</p>
          <p className="text-[13px] text-muted-foreground mt-1">This page needs access to transactions.</p>
        </div>
      </div>
    );
  }

  const postNow = () =>
    actions.postDays.mutate(
      { start: addDaysToDateStr(today, -31), end: today },
      {
        onSuccess: (rows) => {
          const waiting = rows.filter((row) => needsAPerson(row.status)).length;
          toast({
            title: waiting === 0 ? 'The days are up to date' : `${waiting} of ${rows.length} days need you`,
          });
        },
      },
    );

  const postDeposits = (ids: string[]) =>
    actions.postDeposits.mutate(ids, {
      onSuccess: (rows) => toast({ title: rows.map((row) => DEPOSIT_STATUS_LABELS[row.status] ?? row.status).join(', ') }),
    });

  const confirmDepositMatch = (id: string) =>
    actions.confirmDepositMatch.mutate(id, {
      onSuccess: (status) => toast({ title: DEPOSIT_STATUS_LABELS[status] ?? status }),
    });

  const settingsForm = (
    <SettingsForm
      key={`${restaurantId}:${settings.data?.start_date ?? 'new'}`}
      settings={settings.data ?? null}
      defaultStartDate={`${today.slice(0, 7)}-01`}
      canEdit={canSetUp}
      isSaving={actions.saveSettings.isPending}
      onSave={(input) =>
        actions.saveSettings.mutate(input, { onSuccess: () => toast({ title: 'The settings are saved' }) })
      }
    />
  );

  const accountsTab = (
    <TabState queries={[accounts, tenders]}>
      <AccountsTab
        accounts={accounts.data ?? []}
        tenders={tenders.data ?? []}
        canEdit={canSetUp}
        isSaving={actions.saveAccounts.isPending || actions.addAccount.isPending || actions.saveTenderKind.isPending}
        onSaveAccounts={actions.saveAccounts.mutate}
        onAddAccount={actions.addAccount.mutate}
        onSaveTender={actions.saveTenderKind.mutate}
      />
    </TabState>
  );

  return (
    <div className="p-6 space-y-6">
      <PageHeader
        icon={BookOpenCheck}
        iconVariant="blue"
        title="Sales Posting"
        restaurantName={selectedRestaurant?.restaurant?.name}
        subtitle="Put each day of register sales in your books."
        actions={
          isOn && canPost ? (
            <Button
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
              onClick={postNow}
              disabled={actions.postDays.isPending}
            >
              {actions.postDays.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden="true" />}
              Post now
            </Button>
          ) : undefined
        }
      />

      {settings.error && <LoadError message={settings.error.message} />}

      {!settings.error && !isOn && (
        <div className="space-y-6">
          {settingsForm}
          {accountsTab}
        </div>
      )}

      {!settings.error && isOn && (
        <div className="space-y-6">
          <div role="tablist" aria-label="Sales posting" className="flex items-center overflow-x-auto border-b border-border/40">
            {TABS.map(({ id, label }) => (
              <button
                key={id}
                id={`sales-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={tab === id}
                aria-controls="sales-tab-panel"
                onClick={() => setTab(id)}
                className={`relative px-0 py-3 mr-6 text-[14px] font-medium whitespace-nowrap transition-colors ${
                  tab === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
                {tab === id && <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-foreground" />}
              </button>
            ))}
          </div>
          <div id="sales-tab-panel" role="tabpanel" aria-labelledby={`sales-tab-${tab}`}>
            {tab === 'days' && (
              <TabState queries={[days]}>
                <DaysTab
                  days={days.data ?? []}
                  canEdit={canPost}
                  isApproving={actions.approveDay.isPending || actions.acceptAddedSales.isPending}
                  onAcceptSales={actions.acceptAddedSales.mutate}
                  onApprove={actions.approveDay.mutate}
                  onOpenAccounts={() => setTab('accounts')}
                  onOpenSources={() => setTab('settings')}
                />
              </TabState>
            )}
            {tab === 'accounts' && (
              <div className="space-y-6">
                {accountsTab}
                {giftCardAccount.data && giftCardAccount.data.accounts > 0 && (
                  <GiftCardAccountPanel
                    preview={giftCardAccount.data}
                    isSaving={actions.retireGiftCardAccount.isPending}
                    onRetire={actions.retireGiftCardAccount.mutate}
                  />
                )}
              </div>
            )}
            {tab === 'deposits' && (
              <TabState queries={[deposits, toCheck]}>
                <DepositsTab
                  deposits={deposits.data ?? []}
                  toCheck={toCheck.data ?? []}
                  canEdit={canPost}
                  isPosting={actions.postDeposits.isPending || actions.confirmDepositMatch.isPending}
                  onPost={postDeposits}
                  onConfirmMatch={confirmDepositMatch}
                />
              </TabState>
            )}
            {tab === 'imports' && (
              <TabState queries={[imports]}>
                <ImportCheckTab checks={imports.data?.checks ?? []} refunds={imports.data?.refunds ?? []} />
              </TabState>
            )}
            {tab === 'settings' && (
              <div className="space-y-6">
                {settingsForm}
                <TabState queries={[sources]}>
                  <SourcesPanel
                    sources={sources.data ?? []}
                    canEdit={canSetUp && canPost}
                    isSaving={actions.saveSource.isPending}
                    onSave={actions.saveSource.mutate}
                  />
                </TabState>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface TabStateProps {
  queries: { isLoading: boolean; error: Error | null }[];
  children: React.ReactNode;
}

function TabState({ queries, children }: Readonly<TabStateProps>) {
  const failed = queries.find((query) => query.error);
  if (failed?.error) return <LoadError message={failed.error.message} />;
  if (queries.some((query) => query.isLoading)) return <Skeleton className="h-64 w-full rounded-xl" />;
  return <>{children}</>;
}

function LoadError({ message }: Readonly<{ message: string }>) {
  return (
    <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
      <p className="text-[14px] font-medium text-destructive">Sales Posting could not load.</p>
      <p className="text-[13px] text-muted-foreground mt-1">{message}</p>
    </div>
  );
}
