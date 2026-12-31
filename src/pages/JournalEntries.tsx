import { useSearchParams } from 'react-router-dom';

import { EntriesTab } from '@/components/journal-entries/EntriesTab';
import { HistoryTab } from '@/components/journal-entries/HistoryTab';
import { OpeningBalancesTab } from '@/components/journal-entries/OpeningBalancesTab';
import { RecurringTab } from '@/components/journal-entries/RecurringTab';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { PageHeader } from '@/components/PageHeader';

import { BookOpen } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

const TABS = [
  { key: 'entries', label: 'Entries' },
  { key: 'recurring', label: 'Recurring' },
  { key: 'opening', label: 'Opening balances' },
  { key: 'history', label: 'History' },
] as const;

export default function JournalEntries() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability, role } = usePermissions();
  const { today } = useRestaurantClock();
  const [params, setParams] = useSearchParams();
  const active = TABS.find((tab) => tab.key === params.get('tab'))?.key ?? 'entries';
  const restaurantId = selectedRestaurant?.restaurant_id;
  const canEdit = hasCapability('edit:transactions');

  return (
    <div className="p-4 md:p-8 space-y-6">
      <PageHeader icon={BookOpen} iconVariant="emerald" title="Journal Entries" subtitle="Record what the bank does not show, and see who changed what" />
      <PagePurpose page="/journal-entries" />
      <div className="flex overflow-x-auto border-b border-border/40" role="tablist" aria-label="Journal entries">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={`tab-${tab.key}`}
            aria-selected={active === tab.key}
            aria-controls="journal-panel"
            onClick={() => setParams(tab.key === 'entries' ? {} : { tab: tab.key }, { replace: true })}
            className={`relative shrink-0 px-0 py-3 mr-6 text-[14px] font-medium transition-colors ${active === tab.key ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {tab.label}
            {active === tab.key && <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-foreground" />}
          </button>
        ))}
      </div>
      {/* The key starts each tab again when the user changes the restaurant. */}
      <div role="tabpanel" id="journal-panel" aria-labelledby={`tab-${active}`} key={restaurantId}>
        {!restaurantId && <p className="text-[14px] text-muted-foreground">Select a restaurant to see its journal entries.</p>}
        {restaurantId && active === 'entries' && <EntriesTab restaurantId={restaurantId} today={today} canEdit={canEdit} />}
        {restaurantId && active === 'recurring' && <RecurringTab restaurantId={restaurantId} today={today} canEdit={canEdit} isOwner={role === 'owner'} />}
        {restaurantId && active === 'opening' && <OpeningBalancesTab restaurantId={restaurantId} canEdit={canEdit} />}
        {restaurantId && active === 'history' && <HistoryTab restaurantId={restaurantId} />}
      </div>
    </div>
  );
}
