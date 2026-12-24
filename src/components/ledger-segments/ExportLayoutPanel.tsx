import { useRef, useState, type ChangeEvent } from 'react';

import { useVirtualizer } from '@tanstack/react-virtual';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';

import { useToast } from '@/hooks/use-toast';
import {
  fetchDefaultLayout, useDeleteExportLayout, useExportLayouts, useSaveExportLayout, useSegmentAccounts,
  type LedgerSegment, type SegmentAccount,
} from '@/hooks/useLedgerSegments';

import {
  LAYOUT_SECTIONS, LAYOUT_TOTALS, layoutFromJson, layoutFromLabels, type ExportLayout, type LayoutRow,
} from '@/lib/accounting/exportLayout';

import { AccountChips, AccountPicker, LayoutRowEditor, Picker } from './LayoutRowEditor';
import { PanelState } from './PanelState';

interface DraftRow {
  key: string;
  row: LayoutRow;
}

interface Draft {
  id: string | null;
  name: string;
  segmentId: string | null;
  notCaptured: string[];
  rows: DraftRow[];
}

const withKeys = (rows: readonly LayoutRow[]): DraftRow[] => rows.map((row) => ({ key: crypto.randomUUID(), row }));

function describeRow(row: LayoutRow, accounts: readonly SegmentAccount[]): string {
  switch (row.type) {
    case 'section': return LAYOUT_SECTIONS[row.section];
    case 'total': return LAYOUT_TOTALS[row.line_key];
    case 'heading': return 'Title, with no amount';
    case 'subtotal': return 'Subtotal since the last title or subtotal';
    case 'result': return 'Result of all accounts in the layout';
    case 'shares': return 'Share of net sales, for each month';
    case 'blank': return 'Empty row';
    case 'accounts': {
      const names = row.account_ids.map((id) => accounts.find((account) => account.id === id)?.account_name ?? 'Unknown account');
      return names.length > 0 ? names.join(' + ') : 'No accounts';
    }
  }
}

const ALL_COLUMNS = 'all';
const ROW_HEIGHT = 62;

const toDraft = (layout: ExportLayout, id: string | null, name: string, segmentId: string | null): Draft => ({
  id, name, segmentId, notCaptured: layout.not_captured ?? [], rows: withKeys(layout.rows),
});

interface ExportLayoutPanelProps {
  restaurantId: string;
  segments: readonly LedgerSegment[];
}

export function ExportLayoutPanel({ restaurantId, segments }: ExportLayoutPanelProps) {
  const { toast } = useToast();
  const { data: layouts = [], isLoading, error } = useExportLayouts(restaurantId);
  const { data: accounts = [], isLoading: accountsLoading, error: accountsError } = useSegmentAccounts(restaurantId);
  const save = useSaveExportLayout(restaurantId);
  const remove = useDeleteExportLayout(restaurantId);
  const fileInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const draftRows = draft?.rows ?? [];
  const virtualizer = useVirtualizer({
    count: draftRows.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => draftRows[index].key,
    overscan: 10,
  });

  const fail = (title: string, cause: unknown) => toast({
    title, description: cause instanceof Error ? cause.message : 'Unknown error', variant: 'destructive',
  });

  const startNew = async () => {
    try {
      const layout = await fetchDefaultLayout();
      setDraft(toDraft(layout, null, 'New layout', null));
    } catch (cause) {
      fail('Could not load the default layout', cause);
    }
  };

  const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      let layout: ExportLayout;
      if (file.name.toLowerCase().endsWith('.json')) {
        layout = layoutFromJson(await file.text());
      } else {
        const { labelsFromWorkbook, readWorkbook } = await import('@/lib/accounting/segmentWorkbook');
        layout = layoutFromLabels(labelsFromWorkbook(readWorkbook(await file.arrayBuffer())), accounts);
      }
      if (layout.rows.length === 0) throw new Error('The first sheet has no labels');
      setDraft(toDraft(layout, null, file.name.replace(/\.[^.]+$/, '').slice(0, 100), null));
    } catch (cause) {
      fail('Could not read the file', cause);
    }
  };

  // Without the accounts, a loaded label cannot find its account.
  const canEdit = !accountsLoading && !accountsError;

  if (!draft) {
    return (
      <div className="space-y-4">
        <p className="text-[13px] text-muted-foreground">
          A layout sets the rows of the Excel file. You can load a layout file (JSON) or a spreadsheet from your franchise.
          The app reads the labels of the first sheet and proposes a line for each one. It does not keep the amounts.
        </p>
        <PanelState isLoading={isLoading || accountsLoading} error={error ?? accountsError} isEmpty={layouts.length === 0} emptyText="No layouts. The export uses the rows of the report.">
          <ul className="space-y-2">
            {layouts.map((layout) => (
              <li key={layout.id} className="flex items-center justify-between rounded-xl border border-border/40 bg-background p-3">
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium text-foreground">{layout.name}</span>
                  <span className="block truncate text-[13px] text-muted-foreground">
                    {segments.find((segment) => segment.id === layout.segment_id)?.name ?? 'All columns'}
                  </span>
                </span>
                <Button
                  variant="ghost" className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
                  aria-label={`Edit ${layout.name}`}
                  onClick={() => setDraft(toDraft(layout.definition, layout.id, layout.name, layout.segment_id))}
                >
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        </PanelState>
        <div className="flex flex-wrap gap-2">
          <Button onClick={startNew} disabled={!canEdit} className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium">
            New layout
          </Button>
          <Button variant="outline" disabled={!canEdit} onClick={() => fileInput.current?.click()} className="h-9 px-4 rounded-lg text-[13px] font-medium">
            Load a file
          </Button>
          <input
            ref={fileInput} type="file" accept=".json,.xlsx,.xls,.csv" className="hidden"
            aria-label="Layout file" onChange={loadFile}
          />
        </div>
      </div>
    );
  }

  const setRows = (change: (rows: DraftRow[]) => DraftRow[]) =>
    setDraft((current) => (current ? { ...current, rows: change(current.rows) } : current));
  const move = (index: number, step: number) => setRows((rows) => {
    const next = [...rows];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    return next;
  });
  const addRow = () => {
    const [added] = withKeys([{ type: 'accounts', label: 'New row', account_ids: [] }]);
    setRows((rows) => [...rows, added]);
    setOpenKey(added.key);
    // The list has the new row after the next render.
    requestAnimationFrame(() => virtualizer.scrollToIndex(draft.rows.length));
  };
  const close = () => {
    setDraft(null);
    setOpenKey(null);
  };
  const submit = () => save.mutate(
    {
      id: draft.id, name: draft.name, segmentId: draft.segmentId,
      definition: { version: 1, not_captured: draft.notCaptured, rows: draft.rows.map(({ row }) => row) },
    },
    { onSuccess: () => { toast({ title: 'Layout saved' }); close(); } },
  );
  const usedAccounts = new Set([
    ...draft.notCaptured,
    ...draft.rows.flatMap(({ row }) => (row.type === 'accounts' ? row.account_ids : [])),
  ]);

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="layout-name" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Layout name</Label>
        <Input
          id="layout-name" value={draft.name} maxLength={100}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
        />
      </div>
      <Picker
        label="Columns of this layout" value={draft.segmentId ?? ALL_COLUMNS}
        options={[[ALL_COLUMNS, 'All columns'], ...segments.map((segment) => [segment.id, `Only ${segment.name}`] as const)]}
        onChange={(value) => setDraft({ ...draft, segmentId: value === ALL_COLUMNS ? null : value })}
      />
      <div ref={listRef} className="max-h-[45vh] overflow-y-auto">
      <ol className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const { index } = item;
          const { key, row } = draft.rows[index];
          const name = row.label || describeRow(row, accounts);
          const isOpen = openKey === key;
          return (
            <li
              key={key} data-index={index} ref={virtualizer.measureElement}
              className="absolute left-0 top-0 w-full pb-1.5" style={{ transform: `translateY(${item.start}px)` }}
            >
              <div className="rounded-lg border border-border/40 bg-background">
              <div className="flex items-center gap-1 p-2">
                <button
                  type="button" aria-expanded={isOpen} onClick={() => setOpenKey(isOpen ? null : key)}
                  className="min-w-0 flex-1 rounded-md px-2 py-1 text-left hover:bg-muted/50"
                >
                  <span className="block truncate text-[14px] font-medium text-foreground">{name}</span>
                  {row.label && <span className="block truncate text-[13px] text-muted-foreground">{describeRow(row, accounts)}</span>}
                </button>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Move ${name} down`} disabled={index === draft.rows.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDown className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive/80" aria-label={`Delete ${name}`}
                  onClick={() => setRows((rows) => rows.filter((item) => item.key !== key))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {isOpen && (
                <LayoutRowEditor
                  row={row} accounts={accounts} usedAccounts={usedAccounts}
                  onChange={(next) => setRows((rows) => rows.map((item) => (item.key === key ? { key, row: next } : item)))}
                />
              )}
              </div>
            </li>
          );
        })}
      </ol>
      </div>
      <Button variant="outline" onClick={addRow} className="h-9 px-4 rounded-lg text-[13px] font-medium">
        <Plus className="mr-2 h-4 w-4" />Add a row
      </Button>
      <div className="space-y-2 rounded-xl border border-border/40 bg-muted/30 p-4">
        <h3 className="text-[13px] font-semibold text-foreground">Not captured</h3>
        <p className="text-[13px] text-muted-foreground">
          Add the accounts that this file has no line for. They show in the reconciliation to the net income in the books.
        </p>
        <AccountPicker
          accounts={accounts} usedAccounts={usedAccounts}
          onAdd={(id) => setDraft({ ...draft, notCaptured: [...draft.notCaptured, id] })}
        />
        <AccountChips ids={draft.notCaptured} accounts={accounts} onChange={(ids) => setDraft({ ...draft, notCaptured: ids })} />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border/40 pt-4">
        <Button
          onClick={submit} disabled={!draft.name.trim() || draft.rows.length === 0 || save.isPending}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          Save layout
        </Button>
        <Button variant="ghost" onClick={close} className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground">
          Cancel
        </Button>
        {draft.id && (
          <Button
            variant="ghost" disabled={remove.isPending} className="ml-auto h-9 px-4 text-[13px] text-destructive hover:text-destructive/80"
            onClick={() => remove.mutate(draft.id!, { onSuccess: close })}
          >
            Delete layout
          </Button>
        )}
      </div>
    </div>
  );
}
