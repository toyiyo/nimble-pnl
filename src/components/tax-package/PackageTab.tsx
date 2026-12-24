import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileArchive, Loader2, Lock, LockOpen, MinusCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ReportState } from '@/components/tax-package/ReportState';
import { errorText } from '@/components/tax-package/shared';
import {
  useCreateTaxPackage, useLockTaxPackage, useTaxPackageChanges, useTaxPackages, type DownloadState, type TaxPeriod,
} from '@/hooks/useTaxPackage';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useToast } from '@/hooks/use-toast';
import { formatCount, monthSummary, NOT_OVER_WARNING, taxSection, visibleManifest } from '@/lib/taxPackage/sections';
import type { TaxPackageHeader, TaxSectionKey } from '@/lib/taxPackage/types';

interface PackageTabProps {
  restaurantId: string;
  period: TaxPeriod;
  /** The page holds the download, so a tab change does not stop it. */
  downloadState: DownloadState;
  onDownload: (header: TaxPackageHeader, hidden: readonly TaxSectionKey[]) => Promise<void>;
  /** The sections that this user cannot view. */
  hiddenSections: readonly TaxSectionKey[];
  /** Only the owner can lock a package. */
  canLock: boolean;
}

function progressText(state: DownloadState): string {
  if (state.step === 'read') return state.total ? `Page ${state.done} of ${state.total}` : 'The download starts';
  if (state.step === 'files') return 'The browser makes the files';
  return '';
}

const warningClass = 'flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5 text-[13px] text-foreground';

export function PackageTab({ restaurantId, period, downloadState, onDownload, hiddenSections, canLock }: PackageTabProps) {
  const { toast } = useToast();
  const { formatInstant } = useRestaurantClock();
  const { data: packages, isLoading, error, refetch } = useTaxPackages(restaurantId, period);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // With no selection, or after a delete of the selected package, show the newest.
  const selected = packages?.find((item) => item.id === selectedId) ?? packages?.[0];
  const { data: changes = 0 } = useTaxPackageChanges(restaurantId, selected?.id);
  const create = useCreateTaxPackage(restaurantId);
  const lock = useLockTaxPackage(restaurantId);
  const isDownloading = downloadState.step !== 'idle';

  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (cause) {
      toast({ title: failure, description: errorText(cause), variant: 'destructive' });
      void refetch();
    }
  };
  const makePackage = () => run(async () => {
    await create.mutateAsync(period);
    setSelectedId(null);
  }, 'Could not make the package');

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
      {!selected ? (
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
              <p className="text-[14px] font-medium text-foreground">Package of {formatInstant(selected.created_at, 'MMM d, yyyy h:mm a')}</p>
              <p className="text-[13px] text-muted-foreground">{selected.period_start} to {selected.period_end}</p>
              <p className="text-[13px] text-muted-foreground">{monthSummary(selected.months)}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 md:shrink-0 md:justify-end">
              <span role="status" className="text-[13px] text-muted-foreground">{progressText(downloadState)}</span>
              {canLock && (
                <Button
                  variant="outline"
                  className="h-9 rounded-lg px-4 text-[13px] font-medium"
                  disabled={lock.isPending}
                  onClick={() => run(() => lock.mutateAsync({ packageId: selected.id, locked: !selected.locked_at }), 'Could not change the lock')}
                >
                  {selected.locked_at ? <LockOpen className="mr-2 h-4 w-4" aria-hidden="true" /> : <Lock className="mr-2 h-4 w-4" aria-hidden="true" />}
                  {selected.locked_at ? 'Unlock the package' : 'Lock the package'}
                </Button>
              )}
              {makeButton('Make a new package', false)}
              <Button
                onClick={() => run(() => onDownload(selected, hiddenSections), 'Could not download the package')}
                disabled={isDownloading || create.isPending}
                className="h-9 rounded-lg bg-foreground px-4 text-[13px] font-medium text-background hover:bg-foreground/90"
              >
                {isDownloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
                Download ZIP
              </Button>
            </div>
          </div>

          {!selected.is_period_over && (
            <div className={warningClass}>
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {NOT_OVER_WARNING}
            </div>
          )}
          {changes > 0 && (
            <div role="status" className={warningClass}>
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              The ledger, the accounts or the tax lines changed {changes === 1 ? '1 time' : `${changes} times`} after this package. Make a new package to include the changes.
            </div>
          )}

          <ul aria-label="Contents of the package" className="divide-y divide-border/40 rounded-xl border border-border/40">
            {visibleManifest(selected, hiddenSections).map((entry) => (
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

          {packages && packages.length > 1 && (
            <section aria-labelledby="stored-packages" className="space-y-2">
              <h2 id="stored-packages" className="text-[13px] font-semibold text-foreground">Packages of this year</h2>
              <p className="text-[13px] text-muted-foreground">The app keeps the 5 newest packages of each year, and each locked package.</p>
              <ul className="divide-y divide-border/40 rounded-xl border border-border/40">
                {packages.map((item) => {
                  const madeAt = formatInstant(item.created_at, 'MMM d, yyyy h:mm a');
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        aria-label={`Show the package of ${madeAt}`}
                        aria-pressed={item.id === selected.id}
                        onClick={() => setSelectedId(item.id)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[14px] text-foreground transition-colors hover:bg-muted/30 aria-pressed:bg-muted/50"
                      >
                        {madeAt}
                        {item.locked_at && (
                          <span className="flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px]">
                            <Lock className="h-3 w-3" aria-hidden="true" /> Locked
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      )}
    </ReportState>
  );
}
