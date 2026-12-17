import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { useEmployees } from '@/hooks/useEmployees';
import { hasBothPos, loginKey } from '@/lib/commissions/loginKey';
import { usePosLogins, useSavePosLink } from '@/hooks/useCommissions';
import { useToast } from '@/hooks/use-toast';

import {
  confirmAllTargets,
  employeeOptionsByLogin,
  knownLogins,
  linkInputForRow,
  resolveLoginRow,
  saveInOneBatchOrEach,
  type LoginDraft,
  type LoginMatchRow as LoginMatchRowState,
} from '@/lib/commissions/loginMatch';

import { LoginMatchRow } from './LoginMatchRow';
import { LoadErrorRetry } from './LoadErrorRetry';

interface LoginMatchStepProps {
  restaurantId: string | undefined;
  /** The first business date of the window (D4 `p_since`). */
  since: string;
  /** The picked item names from step 1 (D4 `p_item_names`). */
  itemNames: string[];
  canEdit: boolean;
}

/**
 * The body of setup step 2 (D9): the POS logins that sold the picked items.
 * "Confirm" saves one row at once. "Confirm all suggestions" saves each row with a suggestion.
 */
export function LoginMatchStep({ restaurantId, since, itemNames, canEdit }: Readonly<LoginMatchStepProps>) {
  const { toast } = useToast();
  const logins = usePosLogins(restaurantId, since, itemNames);
  const {
    employees,
    loading: employeesLoading,
    error: employeesError,
    refetch: refetchEmployees,
  } = useEmployees(restaurantId ?? null, {
    status: 'all',
  });
  const saveLink = useSavePosLink(restaurantId);
  const [drafts, setDrafts] = useState<Record<string, LoginDraft>>({});
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set());

  const rows = useMemo(
    () => (logins.data ?? []).map((login) => resolveLoginRow(login, employees, drafts[loginKey(login)])),
    [logins.data, employees, drafts],
  );
  const showPosBadge = useMemo(() => hasBothPos(logins.data ?? []), [logins.data]);
  const suggestedRows = useMemo(() => confirmAllTargets(rows), [rows]);
  const optionsByLogin = useMemo(() => employeeOptionsByLogin(employees, rows), [employees, rows]);

  // The save reads the drafts from a ref, so the row callbacks stay the same
  // when a draft changes.
  const draftsRef = useRef(drafts);
  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);

  const loginsById = useMemo(
    () => new Map((logins.data ?? []).map((login) => [loginKey(login), login])),
    [logins.data],
  );

  // The first change of a row keeps the login as shown (`seen`) for the save guard.
  const updateDraft = useCallback(
    (posId: string, change: LoginDraft) => {
      setDrafts((prev) => {
        const seen = prev[posId]?.seen ?? loginsById.get(posId);
        return { ...prev, [posId]: { ...prev[posId], ...change, seen } };
      });
    },
    [loginsById],
  );

  const handleEmployeeChange = useCallback(
    (posId: string, employeeId: string | null) => updateDraft(posId, { employeeId }),
    [updateDraft],
  );
  const handleEarnsChange = useCallback(
    (posId: string, earnsCommission: boolean) => updateDraft(posId, { earnsCommission }),
    [updateDraft],
  );

  const setSaving = useCallback((ids: string[], on: boolean) => {
    setSavingIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const confirmRows = useCallback(
    async (targets: LoginMatchRowState[]) => {
      const ids = targets.map((r) => loginKey(r.login));
      const known = knownLogins(targets, draftsRef.current);
      setSaving(ids, true);
      const result = await saveInOneBatchOrEach(
        targets,
        (batch) => saveLink.mutateAsync({ links: batch.map(linkInputForRow), known }),
        (row) => loginKey(row.login),
      ).finally(() => setSaving(ids, false));
      const { conflict } = result;
      const saved = result.saved.map((r) => loginKey(r.login));
      // A saved link is now the source of its row. A row that another manager
      // changed first shows the latest values, so the manager checks it again.
      const done = [...saved, ...(conflict?.keys ?? [])];
      if (done.length > 0) {
        setDrafts((prev) => {
          const next = { ...prev };
          for (const id of done) delete next[id];
          return next;
        });
      }
      const failed = ids.length - saved.length;
      if (conflict) {
        toast({ title: 'Some matches did not save', description: conflict.message, variant: 'destructive' });
      } else if (failed > 0) {
        toast({
          title: failed === 1 ? 'A match did not save' : `${failed} matches did not save`,
          description: 'Check your connection and try again.',
          variant: 'destructive',
        });
      }
    },
    [saveLink, setSaving, toast],
  );

  const handleConfirm = useCallback((row: LoginMatchRowState) => void confirmRows([row]), [confirmRows]);

  if (logins.isLoading || employeesLoading) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading POS names">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    );
  }

  if (logins.error || employeesError) {
    return (
      <LoadErrorRetry
        message="The POS names could not load."
        onRetry={() => {
          void logins.refetch();
          void refetchEmployees();
        }}
      />
    );
  }

  if (rows.length === 0) {
    return (
      <p className="text-[13px] text-muted-foreground">
        No POS names sold these items in the last 30 days. You can match POS names later on the People tab.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">These POS names sold your items in the last 30 days.</p>
      <Button
        type="button"
        variant="outline"
        onClick={() => void confirmRows(suggestedRows)}
        disabled={!canEdit || suggestedRows.length === 0 || savingIds.size > 0}
        className="h-9 px-4 rounded-lg text-[13px] font-medium"
      >
        Confirm all suggestions
      </Button>
      <div className="space-y-3">
        {rows.map((row) => (
          <LoginMatchRow
            key={loginKey(row.login)}
            row={row}
            options={optionsByLogin.get(loginKey(row.login)) ?? []}
            saving={savingIds.has(loginKey(row.login))}
            canEdit={canEdit}
            showPosBadge={showPosBadge}
            onEmployeeChange={handleEmployeeChange}
            onEarnsChange={handleEarnsChange}
            onConfirm={handleConfirm}
          />
        ))}
      </div>
    </div>
  );
}
