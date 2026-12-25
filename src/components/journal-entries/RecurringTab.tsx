import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { Plus } from 'lucide-react';

import { useOpenOccurrences, useRecurringEntries, type LedgerOccurrence, type RecurringEntry, type RecurringFrequency } from '@/hooks/useRecurringEntries';
import { formatCents } from '@/lib/journalEntryDraft';
import type { PostLine } from '@/lib/journalEntryDraft';

import { OccurrenceDialog } from './OccurrenceDialog';
import { RecurringEntryDialog } from './RecurringEntryDialog';
import { EmptyState, LoadError, LoadingRows } from './TabStates';
import { badgeClass, primaryButton, rowClass } from './styles';

const FREQUENCY: Record<RecurringFrequency, string> = { monthly: 'Each month', quarterly: 'Each quarter', yearly: 'Each year' };
const total = (lines: PostLine[]) => formatCents(Math.round(lines.reduce((sum, line) => sum + Number(line.debit ?? 0), 0) * 100));

interface RecurringTabProps {
  restaurantId: string;
  today: string;
  canEdit: boolean;
  isOwner: boolean;
}

export function RecurringTab({ restaurantId, today, canEdit, isOwner }: Readonly<RecurringTabProps>) {
  const templates = useRecurringEntries(restaurantId);
  const waiting = useOpenOccurrences(restaurantId);
  // null: closed. 'new': a new template.
  const [editing, setEditing] = useState<RecurringEntry | 'new' | null>(null);
  const [checking, setChecking] = useState<LedgerOccurrence | null>(null);

  const error = templates.error ?? waiting.error;
  if (error) {
    return <LoadError error={error} onRetry={() => { void templates.refetch(); void waiting.refetch(); }} />;
  }
  if (!templates.data || !waiting.data) return <LoadingRows />;

  return (
    <div className="space-y-6">
      {waiting.data.rows.length > 0 && (
        <section className="space-y-2" aria-labelledby="waiting-title">
          <h2 id="waiting-title" className="text-[15px] font-semibold text-foreground">Waiting for approval ({waiting.data.rows.length}{waiting.data.hasMore && '+'})</h2>
          <ul className="space-y-2">
            {waiting.data.rows.map((occurrence) => (
              <li key={occurrence.id} className={rowClass}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">{occurrence.description}</p>
                  <p className="text-[13px] text-muted-foreground">{occurrence.entry_date} · {total(occurrence.lines)}</p>
                  {occurrence.reason && <p className="text-[13px] text-destructive">{occurrence.reason}</p>}
                </div>
                {canEdit && (
                  <Button variant="outline" size="sm" onClick={() => setChecking(occurrence)} aria-label={`Check ${occurrence.description}, ${occurrence.entry_date}`}>Check</Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2" aria-labelledby="recurring-title">
        <div className="flex items-center justify-between gap-3">
          <h2 id="recurring-title" className="text-[15px] font-semibold text-foreground">Recurring entries</h2>
          {canEdit && (
            <Button className={primaryButton} onClick={() => setEditing('new')}>
              <Plus className="h-4 w-4 mr-1.5" /> New recurring entry
            </Button>
          )}
        </div>
        {templates.data.length === 0 ? (
          <EmptyState title="No recurring entries">Add one for a cost that repeats, for example one month of prepaid insurance.</EmptyState>
        ) : (
          <ul className="space-y-2">
            {templates.data.map((template) => (
              <li key={template.id} className={rowClass}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">{template.memo}</p>
                  <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                    {FREQUENCY[template.frequency]} from {template.start_date}{template.end_date && ` to ${template.end_date}`} · {total(template.lines)}
                    <span className={badgeClass}>{template.auto_post ? 'Posts automatically' : 'Needs approval'}</span>
                    {!template.is_active && <span className={badgeClass}>Off</span>}
                  </p>
                </div>
                {canEdit && <Button variant="outline" size="sm" onClick={() => setEditing(template)} aria-label={`Edit ${template.memo}`}>Edit</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing && (
        <RecurringEntryDialog restaurantId={restaurantId} today={today} isOwner={isOwner} entry={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
      {checking && <OccurrenceDialog restaurantId={restaurantId} occurrence={checking} onClose={() => setChecking(null)} />}
    </div>
  );
}
