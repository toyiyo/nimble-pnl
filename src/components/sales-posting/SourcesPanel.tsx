import { Switch } from '@/components/ui/switch';
import type { useSalesPostingSources } from '@/hooks/useSalesPosting';
import { sourceLabel } from '@/lib/salesPostingUi';

type SourceRow = NonNullable<ReturnType<typeof useSalesPostingSources>['data']>[number];

interface SourcesPanelProps {
  sources: SourceRow[];
  canEdit: boolean;
  isSaving: boolean;
  onSave: (input: { pos_source: string; is_on: boolean }) => void;
}

/** Two registers can send the same sales. The owner selects the ones that go in the books. */
export function SourcesPanel({ sources, canEdit, isSaving, onSave }: Readonly<SourcesPanelProps>) {
  if (sources.length < 2) return null;

  return (
    <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h2 className="text-[13px] font-semibold text-foreground">Registers that go in your books</h2>
      </div>
      <div className="p-4 space-y-4">
        <p className="text-[13px] text-muted-foreground">
          If two registers send the same sales, keep only one on. If each one has its own sales, keep both on.
        </p>
        <ul className="divide-y divide-border/40">
          {sources.map((row) => {
            const id = `source-${row.pos_source}`;
            return (
              <li key={row.pos_source} className="flex items-center justify-between gap-4 py-3">
                <label htmlFor={row.is_on === null ? undefined : id} className="text-[14px] font-medium text-foreground">
                  {sourceLabel(row.pos_source)}
                  <span className="block text-[13px] font-normal text-muted-foreground">
                    Days with sales: {row.days}. Shared with a different register: {row.shared_days}.
                    {row.is_on === null && ' You did not choose yet.'}
                  </span>
                </label>
                {row.is_on === null ? (
                  <div className="flex gap-2 shrink-0">
                    {[true, false].map((isOn) => (
                      <button
                        key={String(isOn)}
                        type="button"
                        disabled={!canEdit || isSaving}
                        onClick={() => onSave({ pos_source: row.pos_source, is_on: isOn })}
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
                    checked={row.is_on}
                    disabled={!canEdit || isSaving}
                    onCheckedChange={(isOn) => onSave({ pos_source: row.pos_source, is_on: isOn })}
                    className="data-[state=checked]:bg-foreground"
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
