import { useMemo, useState } from 'react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import {
  useSegmentAccounts, useSegmentRules, useSetAccountSegment, useSetRuleSegment, type LedgerSegment,
} from '@/hooks/useLedgerSegments';

import type { LayoutSection } from '@/lib/accounting/exportLayout';
import { kindWords, sharedLabel } from '@/lib/accounting/segmentSetup';

import { PanelState } from './PanelState';
import { SegmentSelect } from './SegmentSelect';
import { MAX_ROWS, SearchList, SourceRow } from './SettingList';

const AUTOMATIC = 'automatic';
const SECTION_NAMES: Record<LayoutSection, string> = {
  sales: 'Sales',
  cogs: 'Cost of goods sold',
  labor: 'Labor',
  controllable: 'Controllable expenses',
  non_controllable: 'Non-controllable expenses',
  other: 'Other income and expenses',
};

interface SectionSelectProps {
  accountName: string;
  value: string | null;
  onChange: (section: string | null) => void;
}

function SectionSelect({ accountName, value, onChange }: SectionSelectProps) {
  return (
    <Select value={value ?? AUTOMATIC} onValueChange={(next) => onChange(next === AUTOMATIC ? null : next)}>
      <SelectTrigger
        aria-label={`Statement section of ${accountName}`}
        className="h-9 w-full text-left text-[13px] bg-muted/30 border-border/40 rounded-lg sm:min-w-0 sm:flex-1"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={AUTOMATIC}>Section: automatic</SelectItem>
        {Object.entries(SECTION_NAMES).map(([section, name]) => <SelectItem key={section} value={section}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

interface SourcePanelProps {
  restaurantId: string;
  segments: readonly LedgerSegment[];
}

export function SegmentAccountsPanel({ restaurantId, segments }: SourcePanelProps) {
  const [search, setSearch] = useState('');
  const { data, isLoading, error, refetch } = useSegmentAccounts(restaurantId);
  const setAccount = useSetAccountSegment(restaurantId);
  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    return (data ?? [])
      .filter((account) => account.is_active && `${account.account_code} ${account.account_name}`.toLowerCase().includes(text))
      .slice(0, MAX_ROWS);
  }, [data, search]);
  return (
    <SearchList
      intro={`Each account has three choices. (1) Who gets a new amount when nothing else decides it. (2) What the report does with amounts that are for all ${kindWords(segments).many}: divide them by sales, or give them all to one ${kindWords(segments).one}. Your books do not change. (3) The section of the income statement.`}
      search={search} onSearch={setSearch} placeholder="Search accounts" count={rows.length}
    >
      <PanelState isLoading={isLoading} error={error} onRetry={() => refetch()} isEmpty={rows.length === 0} emptyText="No accounts found.">
        <ul className="space-y-2">
          {rows.map((account) => (
            <SourceRow key={account.id} title={account.account_name} detail={account.account_code} stacked>
              <div className="flex flex-col gap-2 sm:flex-row">
                <SegmentSelect
                  segments={segments} noneLabel={sharedLabel(segments)} allowShared={false} ariaLabel={`New amounts of ${account.account_name}`}
                  value={account.default_segment_id}
                  onChange={(segmentId) => setAccount.mutate({ id: account.id, default_segment_id: segmentId ?? null })}
                />
                <SegmentSelect
                  segments={segments} noneLabel="Divide by sales" allowShared={false} ariaLabel={`Amounts of ${account.account_name} for all ${kindWords(segments).many}`}
                  value={account.shared_segment_id}
                  onChange={(segmentId) => setAccount.mutate({ id: account.id, shared_segment_id: segmentId ?? null })}
                />
                <SectionSelect
                  accountName={account.account_name} value={account.report_section}
                  onChange={(section) => setAccount.mutate({ id: account.id, report_section: section })}
                />
              </div>
            </SourceRow>
          ))}
        </ul>
      </PanelState>
    </SearchList>
  );
}

export function SegmentRulesPanel({ restaurantId, segments }: SourcePanelProps) {
  const [search, setSearch] = useState('');
  const { data, isLoading, error, refetch } = useSegmentRules(restaurantId);
  const setRule = useSetRuleSegment(restaurantId);
  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    return (data ?? []).filter((rule) => rule.rule_name.toLowerCase().includes(text)).slice(0, MAX_ROWS);
  }, [data, search]);
  return (
    <SearchList
      intro={`A rule gives a category to a new bank line or sale. It can also give the ${kindWords(segments).one}. A rule wins over a register, a bank account and a supplier.`}
      search={search} onSearch={setSearch} placeholder="Search rules" count={rows.length}
    >
      <PanelState isLoading={isLoading} error={error} onRetry={() => refetch()} isEmpty={rows.length === 0} emptyText="No active category rules found.">
        <ul className="space-y-2">
          {rows.map((rule) => (
            <SourceRow key={rule.id} title={rule.rule_name}>
              <SegmentSelect
                segments={segments} noneLabel="Not set" allowShared={false} ariaLabel={`Assignment of the rule ${rule.rule_name}`}
                value={rule.segment_id}
                onChange={(segmentId) => setRule.mutate({ id: rule.id, segmentId: segmentId ?? null })}
              />
            </SourceRow>
          ))}
        </ul>
      </PanelState>
    </SearchList>
  );
}
