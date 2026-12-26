import type { TaxArchive } from './archive';
import { TAX_PACKAGE_SECTIONS, visibleManifest } from './sections';
import type { LoadedTaxPackage, ReportRow, TaxPackageHeader, TaxPackagePage, TaxSectionKey } from './types';

export type FetchTaxPage = (packageId: string, section: TaxSectionKey, page: number) => Promise<TaxPackagePage | null>;

const PARALLEL_REQUESTS = 4;
const NOT_COMPLETE = 'This package is not complete. Make a new package.';

/**
 * Get the stored pages, one page for each request, and compare them with the
 * manifest. A newer build can delete the package during the download.
 */
export async function loadTaxPackage(
  header: TaxPackageHeader,
  fetchPage: FetchTaxPage,
  onProgress?: (done: number, total: number) => void,
  /** Sections that the policy of tax_package_pages refuses for this user. */
  hidden: readonly TaxSectionKey[] = [],
): Promise<LoadedTaxPackage> {
  const manifest = visibleManifest(header, hidden);
  const jobs = manifest.flatMap((entry) => Array.from({ length: entry.page_count }, (_, page) => ({ section: entry.section, page })));
  const pages: ReportRow[][] = new Array(jobs.length);
  let next = 0;
  let done = 0;

  const worker = async () => {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      const { section, page } = jobs[index];
      const result = await fetchPage(header.id, section, page);
      if (!result) {
        next = jobs.length; // stop the other requests
        throw new Error(NOT_COMPLETE);
      }
      pages[index] = result.rows;
      done += 1;
      onProgress?.(done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, worker));

  const rows = Object.fromEntries(TAX_PACKAGE_SECTIONS.map((section) => [section.key, [] as ReportRow[]])) as LoadedTaxPackage['rows'];
  jobs.forEach(({ section }, index) => {
    for (const row of pages[index]) rows[section].push(row);
  });
  if (manifest.some((entry) => rows[entry.section].length !== entry.row_count)) {
    throw new Error(NOT_COMPLETE);
  }
  return { header: { ...header, manifest }, rows };
}

/** Make the files in a web worker, so that the page does not stop. */
export function buildArchiveInWorker(pkg: LoadedTaxPackage): Promise<TaxArchive> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const finish = (action: () => void) => {
      worker.terminate();
      action();
    };
    worker.onmessage = (event: MessageEvent<{ archive?: TaxArchive; error?: string }>) => {
      const { archive, error } = event.data;
      finish(() => (archive ? resolve(archive) : reject(new Error(error))));
    };
    // The worker file did not load, for example after a new release.
    worker.onerror = () => finish(() => reject(new Error('Could not make the files. Load the page again.')));
    worker.postMessage(pkg);
  });
}

export function saveFile({ fileName, bytes }: TaxArchive): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
