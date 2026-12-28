import { useState } from 'react';
import { Link } from 'react-router-dom';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

import { ChevronDown } from 'lucide-react';

import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useSegmentCandidates, useSetItemSegment, type LedgerSegment } from '@/hooks/useLedgerSegments';
import { useSegmentRegisters, useSetRegisterSegment, type SegmentRegister } from '@/hooks/useSegmentSetup';

import { kindWords, registerItemTitle, sharedLabel } from '@/lib/accounting/segmentSetup';
import { countOf } from '@/lib/salesPostingSetup';
import { sourceLabel } from '@/lib/salesPostingUi';

import { PanelState } from './PanelState';
import { SavedText } from './SavedText';
import { SegmentSelect } from './SegmentSelect';
import { MAX_ROWS, SEARCH_DELAY_MS, SearchList, SourceRow } from './SettingList';

const MORE_THAN_ONE = 'more';
const HELP = 'text-[13px] text-muted-foreground';

interface PanelProps {
  restaurantId: string;
  segments: readonly LedgerSegment[];
}

interface RegisterItemsProps extends PanelProps {
  /** '' is all registers. */
  posSystem: string;
  /** The answer for the full register. null: it sells more than one, or it has no answer. */
  registerSegmentId: string | null;
}

/** The categories and items that differ from the answer for the full register. */
function RegisterItems({ restaurantId, segments, posSystem, registerSegmentId }: RegisterItemsProps) {
  const [search, setSearch] = useState('');
  const { data = [], isLoading, error, refetch } = useSegmentCandidates(
    restaurantId, posSystem, useDebouncedValue(search.trim(), SEARCH_DELAY_MS), MAX_ROWS,
  );
  const setItem = useSetItemSegment(restaurantId, posSystem);
  const name = sourceLabel(posSystem);
  const registerSegment = segments.find((segment) => segment.id === registerSegmentId);

  return (
    <div className="space-y-3">
      <SearchList search={search} onSearch={setSearch} placeholder={posSystem ? `Search the items of ${name}` : 'Search the items of all registers'} count={data.length}>
        <PanelState
          isLoading={isLoading} error={error} isEmpty={data.length === 0} onRetry={() => refetch()}
          emptyText={search ? 'No category or item has this name.' : 'No sales in the last 90 days.'}
        >
          <ul className="space-y-2">
            {data.map((item) => {
              const { title, detail } = registerItemTitle(item);
              const hasAllChoice = posSystem !== '' && item.has_all_choice;
              let noneLabel: string | undefined = registerSegment ? `Same as ${name}` : 'No choice';
              if (item.match_type === 'item') noneLabel = 'Same as its category';
              // The row for all registers stays, so "no choice" is not possible here. A category can copy its register.
              if (hasAllChoice && (item.match_type === 'item' || !registerSegment)) noneLabel = undefined;
              return (
                <SourceRow
                  key={`${item.match_type}:${item.match_value}`} title={title}
                  detail={hasAllChoice && item.applies_to === 'all' ? `${detail}. This choice is for all registers` : detail}
                >
                  <SegmentSelect
                    segments={segments} noneLabel={noneLabel} ariaLabel={`Choice for ${title}`}
                    value={item.is_set ? item.segment_id : undefined}
                    onChange={(segmentId) => setItem.mutate({ item, segmentId: segmentId === undefined && hasAllChoice ? registerSegmentId : segmentId })}
                  />
                </SourceRow>
              );
            })}
          </ul>
        </PanelState>
      </SearchList>
      <SavedText mutation={setItem} />
    </div>
  );
}

function ExceptionsTrigger({ label }: { label: string }) {
  return (
    <CollapsibleTrigger className="group flex w-full items-center justify-between rounded-lg py-2 text-left text-[13px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {label}
      <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
    </CollapsibleTrigger>
  );
}

function RegisterCard({ restaurantId, segments, register }: PanelProps & { register: SegmentRegister }) {
  const setRegister = useSetRegisterSegment(restaurantId);
  const [isOpen, setIsOpen] = useState(false);
  const words = kindWords(segments);
  const name = sourceLabel(register.pos_system);
  const options = segments.filter((segment) => segment.is_active || segment.id === register.segment_id);
  const sellsMore = register.is_set && register.segment_id === null;
  const answer = sellsMore ? MORE_THAN_ONE : register.segment_id ?? '';
  const titleId = `register-${register.pos_system}`;

  const choose = (value: string) => {
    setRegister.mutate({ posSystem: register.pos_system, segmentId: value === MORE_THAN_ONE ? null : value });
    if (value === MORE_THAN_ONE) setIsOpen(true);
  };

  return (
    <li className="space-y-3 rounded-xl border border-border/40 bg-background p-4">
      <div>
        <p id={titleId} className="text-[14px] font-medium text-foreground">Which {words.one} uses {name}?</p>
        <p className={HELP}>{countOf(register.sale_count, 'sale')} in the last 90 days</p>
      </div>
      <RadioGroup value={answer} onValueChange={choose} aria-labelledby={titleId} disabled={setRegister.isPending}>
        {[...options.map((segment) => ({ value: segment.id, label: `Only ${segment.name}` })),
          { value: MORE_THAN_ONE, label: `More than one ${words.one}` }].map(({ value, label }) => (
            <Label key={value} className="flex min-h-9 items-center gap-3 text-[14px] font-normal text-foreground">
              <RadioGroupItem value={value} />{label}
            </Label>
        ))}
      </RadioGroup>
      <SavedText mutation={setRegister} />
      {!register.is_in_books && (
        <p className={HELP}>
          The sales of {name} are not in your books now, so the report cannot show them. Turn them on in{' '}
          <Link to="/banking/sales-posting" className="underline underline-offset-4">Sales Posting</Link>.
        </p>
      )}
      {register.is_set && (
        <Collapsible open={isOpen} onOpenChange={setIsOpen}>
          <ExceptionsTrigger
            label={sellsMore
              ? `Choose for each category (${countOf(register.exception_count, 'choice')})`
              : `Exceptions: items of a different ${words.one} (${register.exception_count})`}
          />
          <CollapsibleContent className="space-y-3 pt-2">
            <p className={HELP}>
              {sellsMore
                ? `Choose the ${words.one} of each category. Search for an item that differs from its category. A category with no choice stays "${sharedLabel(segments)}".`
                : `Does ${name} also have items of a different ${words.one}? Change only those rows.`}
            </p>
            <RegisterItems restaurantId={restaurantId} segments={segments} posSystem={register.pos_system} registerSegmentId={register.segment_id} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
}

/** One question for each register, and then only the exceptions. */
export function RegistersPanel({ restaurantId, segments, showAllRegisters = false }: PanelProps & { showAllRegisters?: boolean }) {
  const { data = [], isLoading, error, refetch } = useSegmentRegisters(restaurantId);
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="space-y-4">
      <PanelState
        isLoading={isLoading} error={error} isEmpty={data.length === 0} onRetry={() => refetch()}
        emptyText="No register sales in the last 90 days. You can continue, and come back after you connect a register."
      >
        <ul className="space-y-3">
          {data.map((register) => <RegisterCard key={register.pos_system} restaurantId={restaurantId} segments={segments} register={register} />)}
        </ul>
      </PanelState>
      {data.length > 0 && (
        <p className={HELP}>An answer applies to new sales days. To apply it to past days, use {showAllRegisters ? 'the tab Past entries' : 'the last step of this guide'}.</p>
      )}
      {showAllRegisters && data.length > 0 && (
        <Collapsible open={isOpen} onOpenChange={setIsOpen}>
          <ExceptionsTrigger label="Choices for all registers at the same time" />
          <CollapsibleContent className="pt-2">
            <RegisterItems restaurantId={restaurantId} segments={segments} posSystem="" registerSegmentId={null} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
