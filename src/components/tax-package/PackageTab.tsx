import { AlertTriangle, CheckCircle2, Download, FileArchive, Loader2, MinusCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ReportState } from '@/components/tax-package/ReportState';
import { errorText } from '@/components/tax-package/shared';
import { useCreateTaxPackage, useLatestTaxPackage, type DownloadState, type TaxPeriod } from '@/hooks/useTaxPackage';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useToast } from '@/hooks/use-toast';
import { formatCount, taxSection } from '@/lib/taxPackage/sections';
import type { TaxPackageHeader } from '@/lib/taxPackage/types';

interface PackageTabProps {
  restaurantId: string;
  period: TaxPeriod;
  /** The page holds the download, so a tab change does not stop it. */
  downloadState: DownloadState;
  onDownload: (header: TaxPackageHeader) => Promise<void>;
}

function progressText(state: DownloadState): string {
  if (state.step === 'read') return state.total ? `Page ${state.done} of ${state.total}` : 'The download starts';
  if (state.step === 'files') return 'The browser makes the files';
  return '';
}

export function PackageTab({ restaurantId, period, downloadState, onDownload }: PackageTabProps) {
  const { toast } = useToast();
  const { formatInstant } = useRestaurantClock();
  const { data, isLoading, error, refetch } = useLatestTaxPackage(restaurantId, period);
  const create = useCreateTaxPackage(restaurantId);
  const isDownloading = downloadState.step !== 'idle';

  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (cause) {
      toast({ title: failure, description: errorText(cause), variant: 'destructive' });
      void refetch();
    }
  };
  const makePackage = () => run(() => create.mutateAsync(period), 'Could not make the package');

  const makeButton = (label: string, primary: boolean) => (
    <Button
      onClick={makePackage}
      disabled={create.isPending || isDownloading}
      variant={primary ? 'default' : 'outline'}
      className={primary ? 'h-9 rounded-lg bg-foreground px-4 text-[13px] font-medium text-background hover:bg-foreground/90' : 'h-9 rounded-lg px-4 text-[13px] font-medium'}
    >
      {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <FileArchive className="mr-2 h-4 w-4" aria-hidden="true" />}
      {create.isPending ? 'The build runs' : label}
    </Button>
  );

  return (
    <ReportState isLoading={isLoading} error={error} isEmpty={false} emptyText="" onRetry={() => refetch()}>
      {!data ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-border/40 bg-muted/30 py-16 text-center">
          <FileArchive className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <p className="text-[14px] font-medium text-foreground">No package for this year</p>
          <p className="max-w-md text-[13px] text-muted-foreground">A package has the reports, the general ledger and the sales tax worksheet from one moment.</p>
          {makeButton('Make the package', true)}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-border/40 p-4 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-[14px] font-medium text-foreground">Package of {formatInstant(data.header.created_at, 'MMM d, yyyy h:mm a')}</p>
              <p className="text-[13px] text-muted-foreground">{data.header.period_start} to {data.header.period_end}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span role="status" className="text-[13px] text-muted-foreground">{progressText(downloadState)}</span>
              {makeButton('Make a new package', false)}
              <Button
                onClick={() => run(() => onDownload(data.header), 'Could not download the package')}
                disabled={isDownloading || create.isPending}
                className="h-9 rounded-lg bg-foreground px-4 text-[13px] font-medium text-background hover:bg-foreground/90"
              >
                {isDownloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
                Download ZIP
              </Button>
            </div>
          </div>

          {data.changes > 0 && (
            <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5 text-[13px] text-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              The ledger or the tax lines changed {data.changes === 1 ? '1 time' : `${data.changes} times`} after this package. Make a new package to include the changes.
            </div>
          )}

          <ul aria-label="Contents of the package" className="divide-y divide-border/40 rounded-xl border border-border/40">
            {data.header.manifest.map((entry) => (
              <li key={entry.section} className="flex items-start gap-3 px-4 py-3">
                {entry.status === 'ready'
                  ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-foreground" aria-hidden="true" />
                  : <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <div>
                  <p className="text-[14px] font-medium text-foreground">{taxSection(entry.section).title}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {entry.status === 'ready' ? `${formatCount(entry.row_count)} ${entry.row_count === 1 ? 'row' : 'rows'}` : `Not available: ${entry.reason}`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ReportState>
  );
}
