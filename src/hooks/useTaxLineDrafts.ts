import { useCallback, useRef, useState } from 'react';
import type { TaxLineValues } from '@/hooks/useTaxPackage';

export type TaxLineStatus = 'saving' | 'saved' | 'error';

/** `old` is the value that the user saw before the change. */
type Save = (accountId: string, values: TaxLineValues, old: TaxLineValues) => Promise<void>;

const same = (a: TaxLineValues, b: TaxLineValues) =>
  a.tax_line.trim() === b.tax_line.trim() && a.tax_form.trim() === b.tax_form.trim() && a.note.trim() === b.note.trim();

export const needsTaxLine = (values: TaxLineValues) =>
  !values.tax_line.trim() && !!(values.tax_form.trim() || values.note.trim());

/**
 * The text that the user typed and that the server does not have yet. The page
 * holds it, not the row: a tab change deletes the row before the blur event.
 */
export function useTaxLineDrafts(save: Save) {
  const [drafts, setDrafts] = useState<Record<string, TaxLineValues>>({});
  const [status, setStatus] = useState<Record<string, TaxLineStatus>>({});
  // The refs give the current values to a save that starts from an old render.
  const draftsRef = useRef(drafts);
  const stored = useRef<Record<string, TaxLineValues>>({});
  const queue = useRef<Record<string, Promise<void>>>({});

  const put = useCallback((next: Record<string, TaxLineValues>) => {
    draftsRef.current = next;
    setDrafts(next);
  }, []);

  /** `current` is the value on the server. */
  const change = useCallback((accountId: string, current: TaxLineValues, part: Partial<TaxLineValues>) => {
    stored.current[accountId] ??= current;
    put({ ...draftsRef.current, [accountId]: { ...(draftsRef.current[accountId] ?? current), ...part } });
  }, [put]);

  const discard = useCallback((accountId: string) => {
    const { [accountId]: _old, ...rest } = draftsRef.current;
    delete stored.current[accountId];
    put(rest);
  }, [put]);

  const saveDraft = useCallback((accountId: string): Promise<void> => {
    // One request at a time for each account, so the last text wins.
    const run = async () => {
      const draft = draftsRef.current[accountId];
      if (!draft) return;
      const old = stored.current[accountId];
      if (same(draft, old)) {
        discard(accountId);
        return;
      }
      // The server deletes the form and the note with an empty line. Keep the
      // draft until the user types a line or clears all fields.
      if (needsTaxLine(draft)) return;
      setStatus((all) => ({ ...all, [accountId]: 'saving' }));
      try {
        await save(accountId, draft, old);
        stored.current[accountId] = draft;
        if (draftsRef.current[accountId] === draft) discard(accountId);
        setStatus((all) => ({ ...all, [accountId]: 'saved' }));
      } catch {
        setStatus((all) => ({ ...all, [accountId]: 'error' }));
      }
    };
    const result = (queue.current[accountId] ?? Promise.resolve()).then(run);
    queue.current[accountId] = result;
    return result;
  }, [discard, save]);

  const saveAll = useCallback(
    () => Promise.all(Object.keys(draftsRef.current).map(saveDraft)).then(() => undefined),
    [saveDraft],
  );

  return { drafts, status, change, discard, saveDraft, saveAll };
}
