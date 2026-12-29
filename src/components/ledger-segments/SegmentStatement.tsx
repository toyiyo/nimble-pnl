import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { AlertTriangle, Download, ListChecks, Settings2 } from 'lucide-react';

import { useToast } from '@/hooks/use-toast';
import {
  SEGMENT_KIND_LABELS, fetchFranchiseExport, segmentKind, useExportLayouts, useLedgerSegments, useSegmentStatement,
} from '@/hooks/useLedgerSegments';
import { usePermissions } from '@/hooks/usePermissions';
import { useSaveSetupState, useSetupState } from '@/hooks/useSegmentSetup';

import { kindWords, sharedHelp, type SetupStepId } from '@/lib/accounting/segmentSetup';
import { monthName, monthNames, ROUNDING_NOTE, undividedCauses, type SegmentLine, type SegmentStatementData } from '@/lib/accounting/segmentStatement';
import { toDateOnlyString } from '@/lib/dateOnly';
import { cn, formatCurrency } from '@/lib/utils';

import { INTRO_TITLE, SegmentIntro, WHO_SETS_UP } from './SegmentIntro';
import { SegmentSettingsDialog } from './SegmentSettingsDialog';
import { UnbrandedSalesNote } from './UnbrandedSalesNote';

const REPORT_ROWS = 'report';
const percent = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 2 });
const STICKY = 'sticky left-0 z-10 bg-background px-4 text-left';

function StatementRow({ line, statement, divided }: { line: SegmentLine; statement: SegmentStatementData; divided: boolean }) {
  if (line.type === 'heading' || line.type === 'blank') {
    return (
      <tr>
        <th scope="row" className={cn(STICKY, 'pt-5 pb-1 text-[13px] font-semibold text-foreground')}>{line.label}</th>
        <td colSpan={statement.columns.length} />
      </tr>
    );
  }
  const isTotal = line.type === 'total';
  return (
    <tr className={cn(isTotal && 'border-t border-border/40 font-semibold')}>
      <th scope="row" className={cn(STICKY, 'py-2 text-[14px] text-foreground', isTotal ? 'font-semibold' : 'font-normal')}>
        {line.code && <span className="mr-2 text-[13px] text-muted-foreground">{line.code}</span>}
        {line.label}
      </th>
      {statement.columns.map((column) => {
        const cell = line.cells[column.key];
        const value = divided ? cell?.amount : cell?.direct;
        return (
          <td key={column.key} className="whitespace-nowrap px-4 py-2 text-right text-[14px] tabular-nums text-foreground">
            {formatCurrency(value ?? 0)}
          </td>
        );
      })}
    </tr>
  );
}

function StatementTable({ statement, divided }: { statement: SegmentStatementData; divided: boolean }) {
  const blocks = [
    { title: '', lines: statement.lines.filter((line) => line.type !== 'not_in_layout' && line.type !== 'reconciliation') },
    { title: 'Not in the layout', lines: statement.lines.filter((line) => line.type === 'not_in_layout') },
    { title: 'Reconciliation', lines: statement.lines.filter((line) => line.type === 'reconciliation') },
  ];
  return (
    // The scroll area takes the focus, so a keyboard user can scroll it.
    <div className="overflow-x-auto rounded-xl border border-border/40" role="region" aria-label="Income statement by column" tabIndex={0}>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-border/40">
            <th scope="col" className={cn(STICKY, 'py-3 text-[13px] font-medium text-muted-foreground')}>Line</th>
            {statement.columns.map((column) => (
              <th key={column.key} scope="col" className="whitespace-nowrap px-4 py-3 text-right text-[13px] font-semibold text-foreground">
                {column.name}
              </th>
            ))}
          </tr>
          {statement.shares.map((share) => (
            <tr key={share.month} className="border-b border-border/40">
              <th scope="row" className={cn(STICKY, 'py-2 text-[13px] font-normal text-muted-foreground')}>Share of net sales {monthName(share.month)}</th>
              {statement.columns.map((column) => (
                <td key={column.key} className="px-4 py-2 text-right text-[13px] tabular-nums text-muted-foreground">
                  {percent.format(share.cells[column.key]?.amount ?? 0)}
                </td>
              ))}
            </tr>
          ))}
        </thead>
        {blocks.filter((block) => block.lines.length > 0).map((block) => (
          <tbody key={block.title}>
            {block.title && (
              <StatementRow
                line={{ order: -1, type: 'heading', code: '', label: block.title, cells: {} }}
                statement={statement} divided={divided}
              />
            )}
            {block.lines.map((line) => <StatementRow key={line.order} line={line} statement={statement} divided={divided} />)}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function Notice({ children }: { children: string }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
      <p className="text-[13px] text-foreground">{children}</p>
    </div>
  );
}

interface SegmentStatementProps {
  restaurantId: string;
  restaurantName: string;
  dateFrom: Date;
  dateTo: Date;
  /** With no step, the guide opens where the owner stopped. */
  onOpenSetup: (step?: SetupStepId) => void;
}

/** What is next, until the owner finishes or hides the guide. */
function SetupBanner({ restaurantId, one, onOpenSetup }: { restaurantId: string; one: string; onOpenSetup: () => void }) {
  const { data: setup, isSuccess, error, refetch } = useSetupState(restaurantId);
  const save = useSaveSetupState(restaurantId);
  if (error) {
    return (
      <p role="alert" className="text-[13px] text-muted-foreground">
        Could not check the setup. <Button variant="link" onClick={() => refetch()} className="h-auto p-0 text-[13px] text-foreground underline">Try again</Button>
      </p>
    );
  }
  if (!isSuccess || setup?.finished_at) return null;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/40 bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-[14px] font-medium text-foreground">{setup ? 'The setup is not complete' : 'A guide helps you to check the setup'}</p>
        <p className="text-[13px] text-muted-foreground">
          The guide asks what each register, bank account and supplier has to do with each {one}. It takes a few minutes, and you can stop at any time.
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button onClick={onOpenSetup} className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium">
          {setup ? 'Continue the setup' : 'Open the setup guide'}
        </Button>
        <Button
          variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ step: 'check', isFinished: true })}
          className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          Hide
        </Button>
      </div>
    </div>
  );
}

export function SegmentStatement({ restaurantId, restaurantName, dateFrom, dateTo, onOpenSetup }: SegmentStatementProps) {
  const { toast } = useToast();
  const { hasCapability } = usePermissions();
  const [divided, setDivided] = useState(true);
  const [layoutId, setLayoutId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const start = toDateOnlyString(dateFrom);
  const end = toDateOnlyString(dateTo);

  const segmentsQuery = useLedgerSegments(restaurantId);
  const segments = segmentsQuery.data ?? [];
  const { data: layouts = [], error: layoutsError } = useExportLayouts(restaurantId);
  const activeLayoutId = layouts.some((layout) => layout.id === layoutId) ? layoutId : null;
  const { data: statement, isLoading, error } = useSegmentStatement(restaurantId, start, end, activeLayoutId);

  const canEdit = hasCapability('edit:chart_of_accounts');
  const kind = SEGMENT_KIND_LABELS[segmentKind(segments)];
  const words = kindWords(segments);
  const problem = segmentsQuery.error ?? error;

  const exportFile = async (source: 'page' | 'franchise') => {
    setIsExporting(true);
    try {
      const { buildFranchiseWorkbook, buildSegmentWorkbook, downloadWorkbook } = await import('@/lib/accounting/segmentWorkbook');
      const options = { restaurantName, from: start, to: end, divided };
      if (source === 'franchise') {
        const { layouts: parts, reconciliation } = await fetchFranchiseExport(restaurantId, start, end);
        const named = { ...options, title: 'Franchise report' };
        downloadWorkbook(
          buildFranchiseWorkbook(parts.map((part) => ({ name: part.segment_name, statement: part.statement })), reconciliation, named), named,
        );
      } else if (statement) {
        const named = { ...options, title: `Income statement by ${kind.one.toLowerCase()}` };
        downloadWorkbook(buildSegmentWorkbook(statement, named), named);
      }
    } catch (cause) {
      toast({
        title: 'Could not make the Excel file', variant: 'destructive',
        description: cause instanceof Error ? cause.message : 'Unknown error',
      });
    } finally {
      setIsExporting(false);
    }
  };

  let content;
  if (problem) {
    content = <p role="alert" className="text-[14px] text-destructive">Could not load the report: {problem.message}</p>;
  } else if (segmentsQuery.isLoading || isLoading) {
    content = (
      <div className="space-y-2" role="status" aria-label="Loading">
        {['a', 'b', 'c', 'd', 'e'].map((key) => <Skeleton key={key} className="h-10 w-full rounded-lg" />)}
      </div>
    );
  } else if (segments.length === 0 || !statement) {
    content = (
      <div className="max-w-2xl space-y-5 rounded-xl border border-border/40 bg-background p-6">
        <h2 className="text-[17px] font-semibold text-foreground">{INTRO_TITLE}</h2>
        <SegmentIntro />
        {canEdit ? (
          <Button
            onClick={() => onOpenSetup()}
            className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
          >
            Start the setup
          </Button>
        ) : (
          <p className="text-[14px] text-foreground">{WHO_SETS_UP}</p>
        )}
      </div>
    );
  } else {
    const { withoutBrand, withoutSales } = undividedCauses(statement);
    content = (
      <>
        {withoutBrand.length > 0 && (
          <UnbrandedSalesNote restaurantId={restaurantId} segments={segments} months={withoutBrand} canEdit={canEdit} onOpenSetup={onOpenSetup} />
        )}
        {divided && withoutSales.length > 0 && (
          <Notice>
            {`In ${monthNames(withoutSales)}, the sales of the ${words.many} are zero or less. So the report cannot divide the shared amounts of ${withoutSales.length === 1 ? 'that month' : 'those months'}. They stay in the Shared column.`}
          </Notice>
        )}
        {layoutsError && <Notice>{`Could not load the layouts: ${layoutsError.message}`}</Notice>}
        {statement.lines.some((line) => line.type === 'not_in_layout') && (
          <Notice>Some accounts are not in this layout. They show at the end of the report and of the Excel file.</Notice>
        )}
        <StatementTable statement={statement} divided={divided} />
        <p className="text-[13px] text-muted-foreground">
          {sharedHelp(segments)}{' '}
          {divided ? `The report divides them between the ${words.many} by the sales of each month.` : 'Turn the switch on to divide them by sales.'}
        </p>
        {divided && <p className="text-[13px] text-muted-foreground">{ROUNDING_NOTE}</p>}
      </>
    );
  }

  return (
    <section className="space-y-4" aria-label={`Income statement by ${kind.one.toLowerCase()}`}>
      {segments.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Switch id="divide-shared" checked={divided} onCheckedChange={setDivided} className="data-[state=checked]:bg-foreground" />
            <Label htmlFor="divide-shared" className="text-[14px]">Divide Shared amounts by net sales</Label>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            {layouts.length > 0 && (
              <Select value={activeLayoutId ?? REPORT_ROWS} onValueChange={(value) => setLayoutId(value === REPORT_ROWS ? null : value)}>
                <SelectTrigger aria-label="Layout" className="h-9 w-48 text-[13px] bg-muted/30 border-border/40 rounded-lg">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={REPORT_ROWS}>Standard rows</SelectItem>
                  {layouts.map((layout) => <SelectItem key={layout.id} value={layout.id}>{layout.name}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            {canEdit && (
              <>
                <Button variant="outline" onClick={() => onOpenSetup()} className="h-9 px-4 rounded-lg text-[13px] font-medium">
                  <ListChecks className="mr-2 h-4 w-4" />Setup guide
                </Button>
                <Button variant="outline" onClick={() => setSettingsOpen(true)} className="h-9 px-4 rounded-lg text-[13px] font-medium">
                  <Settings2 className="mr-2 h-4 w-4" />All settings
                </Button>
              </>
            )}
            {layouts.some((layout) => layout.segment_id !== null) && (
              <Button
                variant="outline" onClick={() => exportFile('franchise')} disabled={isExporting}
                className="h-9 px-4 rounded-lg text-[13px] font-medium"
              >
                Franchise file
              </Button>
            )}
            <Button
              onClick={() => exportFile('page')} disabled={!statement || !!problem || isExporting}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              <Download className="mr-2 h-4 w-4" />Export to Excel
            </Button>
          </div>
        </div>
      )}
      {canEdit && segments.length > 0 && <SetupBanner restaurantId={restaurantId} one={words.one} onOpenSetup={() => onOpenSetup()} />}
      {content}
      {canEdit && (
        <SegmentSettingsDialog
          open={settingsOpen} onOpenChange={setSettingsOpen} restaurantId={restaurantId} segments={segments}
        />
      )}
    </section>
  );
}
