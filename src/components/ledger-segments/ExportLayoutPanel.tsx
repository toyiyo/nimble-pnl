import { useRef, useState, type ChangeEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';

import { useToast } from '@/hooks/use-toast';
import {
  fetchDefaultLayout, useDeleteExportLayout, useExportLayouts, useSaveExportLayout, useSegmentAccounts, type SegmentAccount,
} from '@/hooks/useLedgerSegments';

import {
  LAYOUT_SECTIONS, LAYOUT_TOTALS, labelsFromWorkbook, layoutFromJson, layoutFromLabels, type LayoutRow,
} from '@/lib/accounting/exportLayout';

import { LayoutRowEditor } from './LayoutRowEditor';
import { PanelState } from './PanelState';

interface DraftRow {
  key: string;
  row: LayoutRow;
}

interface Draft {
  id: string | null;
  name: string;
  rows: DraftRow[];
}

const withKeys = (rows: readonly LayoutRow[]): DraftRow[] => rows.map((row) => ({ key: crypto.randomUUID(), row }));

function describeRow(row: LayoutRow, accounts: readonly SegmentAccount[]): string {
  switch (row.type) {
    case 'section': return LAYOUT_SECTIONS[row.section];
    case 'total': return LAYOUT_TOTALS[row.line_key];
    case 'heading': return 'Title, with no amount';
    case 'shares': return 'Share of net sales, for each month';
    case 'blank': return 'Empty row';
    case 'accounts': {
      const names = row.account_ids.map((id) => accounts.find((account) => account.id === id)?.account_name ?? 'Unknown account');
      return names.length > 0 ? names.join(' + ') : 'No accounts';
    }
  }
}

export function ExportLayoutPanel({ restaurantId }: { restaurantId: string }) {
  const { toast } = useToast();
  const { data: layouts = [], isLoading, error } = useExportLayouts(restaurantId);
  const { data: accounts = [] } = useSegmentAccounts(restaurantId);
  const save = useSaveExportLayout(restaurantId);
  const remove = useDeleteExportLayout(restaurantId);
  const fileInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const fail = (title: string, cause: unknown) => toast({
    title, description: cause instanceof Error ? cause.message : 'Unknown error', variant: 'destructive',
  });

  const startNew = async () => {
    try {
      const layout = await fetchDefaultLayout();
      setDraft({ id: null, name: 'New layout', rows: withKeys(layout.rows) });
    } catch (cause) {
      fail('Could not load the default layout', cause);
    }
  };

  const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      let rows: LayoutRow[];
      if (file.name.toLowerCase().endsWith('.json')) {
        rows = layoutFromJson(await file.text()).rows;
      } else {
        const XLSX = await import('xlsx');
        rows = layoutFromLabels(labelsFromWorkbook(XLSX.read(await file.arrayBuffer(), { type: 'array' })), accounts).rows;
      }
      if (rows.length === 0) throw new Error('The first sheet has no labels');
      setDraft({ id: null, name: file.name.replace(/\.[^.]+$/, '').slice(0, 100), rows: withKeys(rows) });
    } catch (cause) {
      fail('Could not read the file', cause);
    }
  };

  if (!draft) {
    return (
      <div className="space-y-4">
        <p className="text-[13px] text-muted-foreground">
          A layout sets the rows of the Excel file. You can load a layout file (JSON) or a spreadsheet from your franchise.
          The app reads the labels of the first sheet and proposes a line for each one. It does not keep the amounts.
        </p>
        <PanelState isLoading={isLoading} error={error} isEmpty={layouts.length === 0} emptyText="No layouts. The export uses the rows of the report.">
          <ul className="space-y-2">
            {layouts.map((layout) => (
              <li key={layout.id} className="flex items-center justify-between rounded-xl border border-border/40 bg-background p-3">
                <span className="truncate text-[14px] font-medium text-foreground">{layout.name}</span>
                <Button
                  variant="ghost" className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
                  aria-label={`Edit ${layout.name}`}
                  onClick={() => setDraft({ id: layout.id, name: layout.name, rows: withKeys(layout.definition.rows) })}
                >
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        </PanelState>
        <div className="flex flex-wrap gap-2">
          <Button onClick={startNew} className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium">
            New layout
          </Button>
          <Button variant="outline" onClick={() => fileInput.current?.click()} className="h-9 px-4 rounded-lg text-[13px] font-medium">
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
  };
  const close = () => {
    setDraft(null);
    setOpenKey(null);
  };
  const submit = () => save.mutate(
    { id: draft.id, name: draft.name, definition: { version: 1, rows: draft.rows.map(({ row }) => row) } },
    { onSuccess: () => { toast({ title: 'Layout saved' }); close(); } },
  );
  const usedAccounts = new Set(draft.rows.flatMap(({ row }) => (row.type === 'accounts' ? row.account_ids : [])));

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="layout-name" className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Layout name</Label>
        <Input
          id="layout-name" value={draft.name} maxLength={100}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg"
        />
      </div>
      <ol className="space-y-1.5">
        {draft.rows.map(({ key, row }, index) => {
          const name = row.label || describeRow(row, accounts);
          const isOpen = openKey === key;
          return (
            <li key={key} className="rounded-lg border border-border/40 bg-background">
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
            </li>
          );
        })}
      </ol>
      <Button variant="outline" onClick={addRow} className="h-9 px-4 rounded-lg text-[13px] font-medium">
        <Plus className="mr-2 h-4 w-4" />Add a row
      </Button>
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
