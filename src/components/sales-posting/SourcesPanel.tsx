import { useEffect, useState } from 'react';

import { Panel, type PanelHeading } from '@/components/sales-posting/Panel';
import { HELP_TEXT } from '@/components/sales-posting/styles';
import { Switch } from '@/components/ui/switch';
import type { useSalesPostingSources } from '@/hooks/useSalesPosting';
import { sourcesToChoose } from '@/lib/salesPostingSetup';
import { sourceLabel } from '@/lib/salesPostingUi';

type SourceRow = NonNullable<ReturnType<typeof useSalesPostingSources>['data']>[number];

interface SourcesPanelProps {
  sources: SourceRow[];
  canEdit: boolean;
  isSaving: boolean;
  onSave: (input: { pos_source: string; is_on: boolean }) => void;
  heading?: PanelHeading;
}

/** Two registers can send the same sales. The owner selects the ones that go in the books. */
export function SourcesPanel({ sources, canEdit, isSaving, onSave, heading }: Readonly<SourcesPanelProps>) {
  // The switch replaces the two buttons after a choice, so it takes the focus.
  const [justChosen, setJustChosen] = useState<string | null>(null);
  // The saved value is old until the save and the next read end. A second click needs the new one.
  const [clicked, setClicked] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!isSaving) setClicked({});
  }, [isSaving]);
  const toChoose = new Set(sourcesToChoose(sources).map((row) => row.pos_source));

  if (sources.length === 0) {
    return (
      <Panel title="Registers that go in your books" heading={heading}>
        <p className={`p-4 ${HELP_TEXT}`}>
          No register sent sales in the last 90 days. Your registers show here after their first sales.
        </p>
      </Panel>
    );
  }

  return (
    <Panel title="Registers that go in your books" heading={heading}>
      <div className="p-4 space-y-4">
        <p className={HELP_TEXT}>
          {sources.length === 1
            ? 'You have one register with sales. A different register shows here after its first sales.'
            : 'If two registers send the same sales, keep only one on. If each one has its own sales, keep both on.'}
        </p>
        <ul className="divide-y divide-border/40">
          {sources.map((row) => {
            const id = `source-${row.pos_source}`;
            const needsChoice = toChoose.has(row.pos_source);
            return (
              <li key={row.pos_source} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <label htmlFor={needsChoice ? undefined : id} className="flex-1 basis-48 text-[14px] font-medium text-foreground">
                  {sourceLabel(row.pos_source)}
                  <span className="block text-[13px] font-normal text-muted-foreground">
                    Days with sales: {row.days}.
                    {sources.length > 1 && ` Shared with a different register: ${row.shared_days}.`}
                    {needsChoice && ' Choose on or off.'}
                  </span>
                </label>
                {needsChoice ? (
                  <div className="flex gap-2 shrink-0">
                    {[true, false].map((isOn) => (
                      <button
                        key={String(isOn)}
                        type="button"
                        disabled={!canEdit || isSaving}
                        onClick={() => {
                          setJustChosen(row.pos_source);
                          onSave({ pos_source: row.pos_source, is_on: isOn });
                        }}
                        aria-label={`Turn ${sourceLabel(row.pos_source)} ${isOn ? 'on' : 'off'}`}
                        className="h-9 px-4 rounded-lg border border-border/40 text-[13px] font-medium text-foreground hover:border-border transition-colors disabled:opacity-50"
                      >
                        {isOn ? 'On' : 'Off'}
                      </button>
                    ))}
                  </div>
                ) : (
                  <Switch
                    id={id}
                    // A register with no choice posts, unless it shares a day with a different one.
                    checked={clicked[row.pos_source] ?? row.is_on ?? true}
                    disabled={!canEdit}
                    autoFocus={justChosen === row.pos_source}
                    onCheckedChange={(isOn) => {
                      setClicked((current) => ({ ...current, [row.pos_source]: isOn }));
                      onSave({ pos_source: row.pos_source, is_on: isOn });
                    }}
                    className="data-[state=checked]:bg-foreground"
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Panel>
  );
}
