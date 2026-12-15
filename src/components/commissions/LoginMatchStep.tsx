import { useCallback, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { useEmployees } from '@/hooks/useEmployees';
import { usePosLogins, useSavePosLink } from '@/hooks/useCommissions';
import { useToast } from '@/hooks/use-toast';

import {
  confirmAllTargets,
  employeeOptionsByLogin,
  linkInputForRow,
  resolveLoginRow,
  saveInOneBatchOrEach,
  type LoginDraft,
  type LoginMatchRow as LoginMatchRowState,
} from '@/lib/commissions/loginMatch';

import { CommissionSaveConflictError } from '@/lib/commissions/versionGuard';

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
    () => (logins.data ?? []).map((login) => resolveLoginRow(login, employees, drafts[login.pos_employee_id])),
    [logins.data, employees, drafts],
  );
  const suggestedRows = useMemo(() => confirmAllTargets(rows), [rows]);
  const optionsByLogin = useMemo(() => employeeOptionsByLogin(employees, rows), [employees, rows]);

  const updateDraft = useCallback((posId: string, change: LoginDraft) => {
    setDrafts((prev) => ({ ...prev, [posId]: { ...prev[posId], ...change } }));
  }, []);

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

  const saveRows = useCallback(
    async (targets: LoginMatchRowState[]): Promise<string[]> => {
      const saved = await saveInOneBatchOrEach(targets, (batch) =>
        saveLink.mutateAsync({ links: batch.map(linkInputForRow), known: logins.data ?? [] }),
      );
      return saved.map((r) => r.login.pos_employee_id);
    },
    [saveLink, logins.data],
  );

  const confirmRows = useCallback(
    async (targets: LoginMatchRowState[]) => {
      const ids = targets.map((r) => r.login.pos_employee_id);
      setSaving(ids, true);
      let saved: string[] = [];
      let conflict: CommissionSaveConflictError | null = null;
      try {
        saved = await saveRows(targets);
      } catch (error) {
        // Another manager saved some of these matches first. The others saved.
        if (!(error instanceof CommissionSaveConflictError)) throw error;
        conflict = error;
        const conflicted = new Set(error.keys);
        saved = ids.filter((id) => !conflicted.has(id));
      } finally {
        setSaving(ids, false);
      }
      // A saved link is now the source of its row. Drop its draft.
      if (saved.length > 0) {
        setDrafts((prev) => {
          const next = { ...prev };
          for (const id of saved) delete next[id];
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
    [saveRows, setSaving, toast],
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
            key={row.login.pos_employee_id}
            row={row}
            options={optionsByLogin.get(row.login.pos_employee_id) ?? []}
            saving={savingIds.has(row.login.pos_employee_id)}
            canEdit={canEdit}
            onEmployeeChange={handleEmployeeChange}
            onEarnsChange={handleEarnsChange}
            onConfirm={handleConfirm}
          />
        ))}
      </div>
    </div>
  );
}
