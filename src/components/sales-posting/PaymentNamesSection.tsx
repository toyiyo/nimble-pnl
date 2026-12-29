import { useId, useState } from 'react';

import { Panel, type PanelHeading } from '@/components/sales-posting/Panel';
import { FIELD, HELP_TEXT } from '@/components/sales-posting/styles';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { usePosTenderNames } from '@/hooks/useSalesPosting';
import { ALL_NAMES_HAVE_A_KIND, CHECKED_DAYS, countOf, tendersToChoose, type SourceChoice } from '@/lib/salesPostingSetup';
import { sourceLabel, TENDER_KIND_HELP, TENDER_KIND_LABELS, type TenderKind } from '@/lib/salesPostingUi';

type TenderRow = NonNullable<ReturnType<typeof usePosTenderNames>['data']>[number];

const KINDS = Object.keys(TENDER_KIND_LABELS) as TenderKind[];
/** A register that sends no payments has one kind for the full day. */
const FULL_DAY_KINDS: ReadonlySet<TenderKind> = new Set<TenderKind>(['card', 'cash', 'delivery']);

const keyOfTender = (row: TenderRow) => `${row.pos_source}/${row.tender_name}`;

interface PaymentNamesSectionProps {
  tenders: TenderRow[];
  sources: SourceChoice[];
  canEdit: boolean;
  onSave: (input: { pos_source: string; tender_name: string; kind: TenderKind }) => void;
  heading?: PanelHeading;
}

export function PaymentNamesSection({ tenders, sources, canEdit, onSave, heading }: Readonly<PaymentNamesSectionProps>) {
  const baseId = useId();
  const toChoose = new Set(tendersToChoose(tenders, sources).map(keyOfTender));
  const verb = toChoose.size === 1 ? 'needs' : 'need';
  // The names that need a choice come first. They stay there after the choice, so the
  // focus does not move.
  const [firstKeys, setFirstKeys] = useState(toChoose);
  // A later read can bring a new name that needs a choice.
  if ([...toChoose].some((key) => !firstKeys.has(key))) setFirstKeys(new Set([...firstKeys, ...toChoose]));
  const rows = [...tenders].sort((a, b) => Number(firstKeys.has(keyOfTender(b))) - Number(firstKeys.has(keyOfTender(a))));

  if (tenders.length === 0) {
    return (
      <Panel title="Payment names on the register" heading={heading}>
        <p className={`p-4 ${HELP_TEXT}`}>
          The register sent no sales in the last {CHECKED_DAYS} days. The payment names show here after the first sales.
        </p>
      </Panel>
    );
  }

  return (
    <Panel title="Payment names on the register" heading={heading}>
      <div className="space-y-4 p-4 border-b border-border/40">
        <p role="status" className="text-[14px] font-medium text-foreground">
          {toChoose.size === 0 ? `${ALL_NAMES_HAVE_A_KIND}.` : `${countOf(toChoose.size, 'name')} ${verb} your choice.`}
        </p>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {KINDS.map((kind) => (
            <div key={kind}>
              <dt className="text-[13px] font-medium text-foreground">{TENDER_KIND_LABELS[kind]}</dt>
              <dd className={HELP_TEXT}>{TENDER_KIND_HELP[kind]}</dd>
            </div>
          ))}
        </dl>
      </div>
      <ul className="divide-y divide-border/40">
        {rows.map((row, index) => {
          const id = `${baseId}-${index}`;
          return (
            <li key={keyOfTender(row)} className="grid gap-2 p-4 sm:grid-cols-2 sm:items-center">
              <div className="min-w-0">
                <label htmlFor={id} className="text-[14px] font-medium text-foreground break-words">
                  {row.tender_name || 'All payments of the day'}
                </label>
                <p className={HELP_TEXT}>
                  {sourceLabel(row.pos_source)}
                  {!row.tender_name && '. This register sends no payment data.'}
                </p>
                {toChoose.has(keyOfTender(row)) && (
                  <p className="text-[13px] font-medium text-warning-strong">Needs your choice</p>
                )}
              </div>
              <Select
                value={row.kind ?? ''}
                onValueChange={(kind) =>
                  onSave({ pos_source: row.pos_source, tender_name: row.tender_name, kind: kind as TenderKind })
                }
                disabled={!canEdit}
              >
                <SelectTrigger id={id} className={FIELD}>
                  <SelectValue placeholder="Choose a kind" />
                </SelectTrigger>
                <SelectContent>
                  {KINDS.filter((kind) => row.tender_name || FULL_DAY_KINDS.has(kind)).map((kind) => (
                    <SelectItem key={kind} value={kind}>{TENDER_KIND_LABELS[kind]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
