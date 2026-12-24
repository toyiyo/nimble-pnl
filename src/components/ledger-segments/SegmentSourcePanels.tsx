import { useMemo, useState, type ReactNode } from 'react';

import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  useSegmentAccounts, useSegmentCandidates, useSegmentRules, useSetAccountSegment, useSetItemSegment, useSetRuleSegment,
  type LedgerSegment,
} from '@/hooks/useLedgerSegments';

import type { LayoutSection } from '@/lib/accounting/exportLayout';
import { cn } from '@/lib/utils';

import { PanelState } from './PanelState';
import { SegmentSelect } from './SegmentSelect';

/** The lists show this number of rows. The search finds the other rows. */
const MAX_ROWS = 75;
const SEARCH_DELAY_MS = 300;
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
        className="h-9 w-full text-[13px] bg-muted/30 border-border/40 rounded-lg sm:w-44 shrink-0"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={AUTOMATIC}>Automatic (from the account type)</SelectItem>
        {Object.entries(SECTION_NAMES).map(([section, name]) => <SelectItem key={section} value={section}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

interface SourcePanelProps {
  restaurantId: string;
  segments: readonly LedgerSegment[];
}

interface SearchListProps {
  intro: string;
  search: string;
  onSearch: (value: string) => void;
  placeholder: string;
  count: number;
  children: ReactNode;
}

function SearchList({ intro, search, onSearch, placeholder, count, children }: SearchListProps) {
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">{intro}</p>
      <Input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
      />
      {children}
      {count >= MAX_ROWS && (
        <p className="text-[13px] text-muted-foreground">The list shows the first {MAX_ROWS} rows. Use the search to find more.</p>
      )}
    </div>
  );
}

interface SourceRowProps {
  title: string;
  detail?: string;
  /** Put the controls below the title. */
  stacked?: boolean;
  children: ReactNode;
}

function SourceRow({ title, detail, stacked = false, children }: SourceRowProps) {
  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border border-border/40 bg-background p-3',
        !stacked && 'sm:flex-row sm:items-center sm:justify-between',
      )}
    >
      <div className="min-w-0">
        <p className="truncate text-[14px] font-medium text-foreground">{title}</p>
        {detail && <p className="truncate text-[13px] text-muted-foreground">{detail}</p>}
      </div>
      {children}
    </li>
  );
}

export function SegmentItemsPanel({ restaurantId, segments }: SourcePanelProps) {
  const [search, setSearch] = useState('');
  const { data = [], isLoading, error } = useSegmentCandidates(restaurantId, useDebouncedValue(search.trim(), SEARCH_DELAY_MS), MAX_ROWS);
  const setItem = useSetItemSegment(restaurantId);
  return (
    <SearchList
      intro="Set a register category first. Then set the items that differ from their category. A change applies to new sales days. To apply it to past days, use Post now for the sales. It covers the last 31 days."
      search={search} onSearch={setSearch} placeholder="Search register items" count={data.length}
    >
      <PanelState isLoading={isLoading} error={error} isEmpty={data.length === 0} emptyText="No register items in the last 90 days.">
        <ul className="space-y-2">
          {data.map((item) => (
            <SourceRow
              key={`${item.match_type}:${item.match_value}`}
              title={item.label}
              detail={item.match_type === 'category' ? 'Category' : `Item${item.pos_category ? ` in ${item.pos_category}` : ''}`}
            >
              <SegmentSelect
                segments={segments} noneLabel="Not set" ariaLabel={`Assignment of ${item.label}`}
                value={item.is_set ? item.segment_id : undefined}
                onChange={(segmentId) => setItem.mutate({ item, segmentId })}
              />
            </SourceRow>
          ))}
        </ul>
      </PanelState>
    </SearchList>
  );
}

export function SegmentAccountsPanel({ restaurantId, segments }: SourcePanelProps) {
  const [search, setSearch] = useState('');
  const { data, isLoading, error } = useSegmentAccounts(restaurantId);
  const setAccount = useSetAccountSegment(restaurantId);
  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    return (data ?? [])
      .filter((account) => account.is_active && `${account.account_code} ${account.account_name}`.toLowerCase().includes(text))
      .slice(0, MAX_ROWS);
  }, [data, search]);
  return (
    <SearchList
      intro="The first choice sets new lines, if no user, rule or register item sets them. The second choice tells the report what to do with the Shared amounts of the account. It does not change the ledger. The third choice sets the section of the income statement."
      search={search} onSearch={setSearch} placeholder="Search accounts" count={rows.length}
    >
      <PanelState isLoading={isLoading} error={error} isEmpty={rows.length === 0} emptyText="No accounts found.">
        <ul className="space-y-2">
          {rows.map((account) => (
            <SourceRow key={account.id} title={account.account_name} detail={account.account_code} stacked>
              <div className="flex flex-col gap-2 sm:flex-row">
                <SegmentSelect
                  segments={segments} noneLabel="New lines: Shared" allowShared={false} ariaLabel={`New lines of ${account.account_name}`}
                  value={account.default_segment_id}
                  onChange={(segmentId) => setAccount.mutate({ id: account.id, default_segment_id: segmentId ?? null })}
                />
                <SegmentSelect
                  segments={segments} noneLabel="Divide by sales" allowShared={false} ariaLabel={`Shared amounts of ${account.account_name}`}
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
  const { data, isLoading, error } = useSegmentRules(restaurantId);
  const setRule = useSetRuleSegment(restaurantId);
  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    return (data ?? []).filter((rule) => rule.rule_name.toLowerCase().includes(text)).slice(0, MAX_ROWS);
  }, [data, search]);
  return (
    <SearchList
      intro="A rule wins over a register item and over an account default."
      search={search} onSearch={setSearch} placeholder="Search rules" count={rows.length}
    >
      <PanelState isLoading={isLoading} error={error} isEmpty={rows.length === 0} emptyText="No active category rules found.">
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
