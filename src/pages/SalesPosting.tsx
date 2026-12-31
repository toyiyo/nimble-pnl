import { useState } from 'react';

import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { PageHeader } from '@/components/PageHeader';
import { AccountsTab } from '@/components/sales-posting/AccountsTab';
import { DaysTab } from '@/components/sales-posting/DaysTab';
import { DepositsTab } from '@/components/sales-posting/DepositsTab';
import { GiftCardAccountPanel } from '@/components/sales-posting/GiftCardAccountPanel';
import { HowItWorks } from '@/components/sales-posting/HowItWorks';
import { ImportCheckTab } from '@/components/sales-posting/ImportCheckTab';
import { LoadError, LoadState } from '@/components/sales-posting/LoadState';
import { PostingStatusLine } from '@/components/sales-posting/PostingStatusLine';
import { SettingsForm } from '@/components/sales-posting/SettingsForm';
import { SetupGuide, WHO_STARTS } from '@/components/sales-posting/SetupGuide';
import { SourcesPanel } from '@/components/sales-posting/SourcesPanel';
import { HELP_TEXT, PRIMARY_BUTTON } from '@/components/sales-posting/styles';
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
  useHasDepositMatchRule,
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
import { depositsThatNeedYou, hasCardSales, POST_NOW_DAYS, postingStatus, unfinishedChoices } from '@/lib/salesPostingSetup';
import { DEPOSIT_STATUS_LABELS, needsAPerson } from '@/lib/salesPostingUi';

const TABS = [
  { id: 'days', label: 'Days' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'deposits', label: 'Deposits' },
  { id: 'imports', label: 'Import check' },
  { id: 'settings', label: 'Settings' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** A new restaurant gets a new page, so no choice of the last restaurant stays. */
export default function SalesPosting() {
  const { selectedRestaurant } = useRestaurantContext();
  return <RestaurantSalesPosting key={selectedRestaurant?.restaurant_id} />;
}

function RestaurantSalesPosting() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability, isResolved, role } = usePermissions();
  const { today } = useRestaurantClock();
  const { toast } = useToast();
  const [tab, setTab] = useState<TabId>('days');
  const [startedHere, setStartedHere] = useState(false);

  const canView = hasCapability('view:transactions');
  const canPost = hasCapability('edit:transactions');
  const canSeeAccounts = hasCapability('view:chart_of_accounts');
  const canSetUp = hasCapability('edit:chart_of_accounts');
  const restaurantId = canView ? selectedRestaurant?.restaurant_id ?? null : null;

  const settings = useSalesPostingSettings(restaurantId);
  const isOn = Boolean(settings.data);
  // Before a future start, the status line names the setup steps that are not done.
  const isBeforeStart = Boolean(settings.data && settings.data.start_date > today);
  const days = usePosSalesDays(restaurantId, isOn, !isBeforeStart);
  const needsSetupData = isOn && (tab === 'accounts' || isBeforeStart);
  const accounts = useSalesPostingAccounts(restaurantId, needsSetupData && canSeeAccounts);
  const canSeeDepositMatch = hasCapability('view:banking') && hasCapability('view:pos_sales');
  const depositMatch = useHasDepositMatchRule(restaurantId, isOn && canSeeDepositMatch);
  const hasNoMatchRule = depositMatch.data === false;
  const tenders = usePosTenderNames(restaurantId, needsSetupData || (isOn && hasNoMatchRule));
  const sources = useSalesPostingSources(restaurantId, needsSetupData || (isOn && (hasNoMatchRule || tab === 'settings')));
  const deposits = useDepositsCategorizedAsSales(restaurantId, isOn);
  const toCheck = useCardDepositsToCheck(restaurantId, isOn);
  // The database function also accepts only the owner.
  const giftCardAccount = useGiftCardAccountPreview(restaurantId, isOn && tab === 'accounts' && role === 'owner');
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
      { start: addDaysToDateStr(today, -POST_NOW_DAYS), end: today },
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

  const statusQueries = [
    days, deposits, toCheck,
    ...(canSeeDepositMatch ? [depositMatch] : []),
    ...(isBeforeStart || hasNoMatchRule ? [tenders, sources] : []),
    ...(isBeforeStart && canSeeAccounts ? [accounts] : []),
  ];
  const status = settings.data && postingStatus({
    isLoading: statusQueries.some((query) => query.isLoading),
    hasError: statusQueries.some((query) => query.error),
    startDate: settings.data.start_date,
    today,
    days: days.data ?? [],
    deposits: depositsThatNeedYou(deposits.data ?? [], toCheck.data ?? []),
    unfinishedSteps: isBeforeStart
      ? unfinishedChoices({
          accounts: accounts.data ?? [],
          tenders: tenders.data ?? [],
          sources: sources.data ?? [],
        }).map((step) => step.title)
      : [],
    needsDepositMatch: hasNoMatchRule && hasCardSales(tenders.data ?? [], sources.data ?? []),
  });

  return (
    <div className="p-6 space-y-6">
      <PageHeader
        icon={BookOpenCheck}
        iconVariant="blue"
        title="Sales Posting"
        restaurantName={selectedRestaurant?.restaurant?.name}
        subtitle="Your register gives the sales in your books. Your bank deposits only pay them."
        actions={
          isOn && canPost ? (
            <Button
              className={PRIMARY_BUTTON}
              onClick={postNow}
              disabled={actions.postDays.isPending}
            >
              {actions.postDays.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden="true" />}
              Post now
            </Button>
          ) : undefined
        }
      />

      <PagePurpose page="/banking/sales-posting" />

      {settings.error && <LoadError message={settings.error.message} />}

      {!settings.error && !isOn && !canSeeAccounts && (
        <>
          <HowItWorks />
          <p className={HELP_TEXT}>{WHO_STARTS}</p>
        </>
      )}

      {!settings.error && !isOn && canSeeAccounts && (
        <SetupGuide
          restaurantId={restaurantId}
          today={today}
          canSetUp={canSetUp}
          canPost={canPost}
          canSeeDepositMatch={canSeeDepositMatch}
          onStart={() => setStartedHere(true)}
        />
      )}

      {!settings.error && isOn && (
        <div className="space-y-6">
          {status && (
            <PostingStatusLine
              status={status}
              takesFocus={startedHere}
              onOpenDays={() => setTab('days')}
              onOpenDeposits={() => setTab('deposits')}
            />
          )}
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
              <LoadState queries={[days]}>
                <DaysTab
                  days={days.data ?? []}
                  canEdit={canPost}
                  isApproving={actions.approveDay.isPending || actions.acceptAddedSales.isPending}
                  onAcceptSales={actions.acceptAddedSales.mutate}
                  onApprove={actions.approveDay.mutate}
                  onOpenAccounts={() => setTab('accounts')}
                  onOpenSources={() => setTab('settings')}
                />
              </LoadState>
            )}
            {tab === 'accounts' && (
              <div className="space-y-6">
                {!canSeeAccounts && <p className={HELP_TEXT}>You need access to the chart of accounts to see this tab.</p>}
                {canSeeAccounts && <LoadState queries={[accounts, tenders, sources]}>
                  <AccountsTab
                    accounts={accounts.data ?? []}
                    tenders={tenders.data ?? []}
                    sources={sources.data ?? []}
                    canEdit={canSetUp}
                    isSaving={actions.isSavingAccounts}
                    onSaveAccounts={actions.saveAccounts.mutate}
                    onAddAccount={actions.addAccount.mutate}
                    onResetCategories={actions.resetCategories.mutate}
                    onSaveTender={actions.saveTenderKind.mutate}
                  />
                </LoadState>}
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
              <LoadState queries={[deposits, toCheck]}>
                <DepositsTab
                  deposits={deposits.data ?? []}
                  toCheck={toCheck.data ?? []}
                  canEdit={canPost}
                  isPosting={actions.postDeposits.isPending || actions.confirmDepositMatch.isPending}
                  onPost={postDeposits}
                  onConfirmMatch={confirmDepositMatch}
                />
              </LoadState>
            )}
            {tab === 'imports' && (
              <LoadState queries={[imports]}>
                <ImportCheckTab checks={imports.data?.checks ?? []} refunds={imports.data?.refunds ?? []} />
              </LoadState>
            )}
            {tab === 'settings' && (
              <div className="space-y-6">
                {settings.data && (
                  <SettingsForm
                    key={settings.data.start_date}
                    restaurantId={restaurantId}
                    settings={settings.data}
                    canEdit={canSetUp && canPost}
                    isSaving={actions.saveSettings.isPending}
                    onSave={(input) =>
                      actions.saveSettings.mutate(input, { onSuccess: () => toast({ title: 'The settings are saved' }) })
                    }
                  />
                )}
                <LoadState queries={[sources]}>
                  <SourcesPanel
                    sources={sources.data ?? []}
                    canEdit={canSetUp && canPost}
                    isSaving={actions.saveSource.isPending}
                    onSave={actions.saveSource.mutate}
                  />
                </LoadState>
                <HowItWorks />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
