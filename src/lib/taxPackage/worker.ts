import { buildTaxArchive } from './archive';
import type { LoadedTaxPackage } from './types';

const post = (message: unknown, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage: (m: unknown, t: Transferable[]) => void }).postMessage(message, transfer);

self.onmessage = (event: MessageEvent<LoadedTaxPackage>) => {
  try {
    const archive = buildTaxArchive(event.data);
    post({ archive }, [archive.bytes.buffer]);
  } catch (error) {
    post({ error: error instanceof Error ? error.message : 'Could not make the files.' });
  }
};
