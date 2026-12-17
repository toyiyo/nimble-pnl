import { memo, useCallback, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { Check } from 'lucide-react';

import { useToastConnection } from '@/hooks/useToastConnection';
import { useEmployees } from '@/hooks/useEmployees';
import { usePosLogins, useSavePosLink } from '@/hooks/useCommissions';
import { useToast } from '@/hooks/use-toast';

import type { PosLinkInput, PosLogin } from '@/hooks/useCommissions';

import { hasBothPos, loginKey, posLoginTag } from '@/lib/commissions/loginKey';
import {
  employeeOptionsByLogin,
  resolveLoginRow,
  type EmployeeOption,
  type LoginDraft,
  type LoginMatchRow,
} from '@/lib/commissions/loginMatch';
import {
  peopleSalesSince,
  planPeopleChange,
  salesWindowLabel,
  scheduledChangeText,
  sortPeopleRows,
  type PendingLinkChange,
} from '@/lib/commissions/peopleTab';

import { CommissionSaveConflictError } from '@/lib/commissions/versionGuard';

import { EmployeeCombobox } from './EmployeeCombobox';
import { LoadErrorRetry } from './LoadErrorRetry';
import { PosLoginTag } from './PosLoginTag';
import { LinkChangeDialog } from './LinkChangeDialog';

interface PeopleTabProps {
  restaurantId: string | undefined;
  /** The restaurant business date of today. */
  today: string;
  /** The first day of the page pay period. An earlier period widens the sales window. */
  periodStart: string;
  canEdit: boolean;
}

interface PeopleRowProps {
  row: LoginMatchRow;
  /** "in 30 days" or "since Oct 1, 2026". */
  windowLabel: string;
  /** The scheduled change of the link, or null. */
  scheduled: string | null;
  options: readonly EmployeeOption[];
  saving: boolean;
  canEdit: boolean;
  showPosBadge: boolean;
  onChange: (key: string, change: LoginDraft) => void;
}

/** One POS name on the People tab: the employee, the suggestion and the switch (D9). */
const PeopleRow = memo(function PeopleRow({
  row,
  windowLabel,
  scheduled,
  options,
  saving,
  canEdit,
  showPosBadge,
  onChange,
}: Readonly<PeopleRowProps>) {
  const key = loginKey(row.login);
  const baseId = `people-${key.replace(/[^a-zA-Z0-9]+/g, '-')}`;
  const switchId = `${baseId}-earns`;
  const disabled = !canEdit || saving;
  const sold = row.login.line_count;

  return (
    <div className="flex flex-col gap-3 p-4 rounded-xl border border-border/40 bg-background sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-foreground">
          {row.name} <PosLoginTag login={row.login} showBadge={showPosBadge} />
        </p>
        <p className="text-[13px] text-muted-foreground">
          {sold} {sold === 1 ? 'sale' : 'sales'} {windowLabel}
        </p>
        {scheduled && <p className="text-[13px] text-muted-foreground">{scheduled}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-full sm:w-[220px]">
          <EmployeeCombobox
            id={`${baseId}-employee`}
            options={options}
            value={row.employeeId}
            onChange={(employeeId) => onChange(key, { employeeId })}
            disabled={disabled}
            ariaLabel={`Employee for ${row.name} (${posLoginTag(row.login)})`}
          />
        </div>
        {row.showSuggested && (
          <>
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">Suggested</span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => onChange(key, {})}
              disabled={disabled}
              aria-label={`Confirm match for ${row.name}`}
              className="h-9 w-9 rounded-lg"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
            </Button>
          </>
        )}
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            checked={row.earnsCommission}
            onCheckedChange={(checked) => onChange(key, { earnsCommission: checked })}
            disabled={disabled}
            className="data-[state=checked]:bg-foreground"
          />
          <Label htmlFor={switchId} className="text-[13px] text-muted-foreground">
            Pays commission
            <span className="sr-only"> for {row.name}</span>
          </Label>
        </div>
      </div>
    </div>
  );
});

function ToastNoAccessNote() {
  return (
    <p className="text-[13px] text-muted-foreground">
      Toast does not send employee names. Add the labor.employees:read scope to your Toast API credentials, or link each server by hand.
    </p>
  );
}

/**
 * The People tab (D9, U9): one row for each POS name with a sale in the last
 * 30 days or in the page pay period. The first save of a name saves at once.
 * A later change asks for "Starts on".
 */
export function PeopleTab({ restaurantId, today, periodStart, canEdit }: Readonly<PeopleTabProps>) {
  const { toast } = useToast();
  const since = peopleSalesSince(today, periodStart);
  const windowLabel = salesWindowLabel(since, today);
  const logins = usePosLogins(restaurantId, since, undefined, today);
  const {
    employees,
    loading: employeesLoading,
    error: employeesError,
    refetch: refetchEmployees,
  } = useEmployees(restaurantId ?? null, {
    status: 'all',
  });
  const saveLink = useSavePosLink(restaurantId);
  const { isConnected: toastConnected, connection: toastConnection } = useToastConnection(restaurantId ?? null);
  const toastNoAccess = toastConnection?.employees_sync_status === 'no_access';
  const [drafts, setDrafts] = useState<Record<string, LoginDraft>>({});
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set());
  // The dialog change and the login as shown when the change started (save guard).
  const [pending, setPending] = useState<{ change: PendingLinkChange; seen: PosLogin } | null>(null);

  const loginsById = useMemo(
    () => new Map((logins.data ?? []).map((login) => [loginKey(login), login])),
    [logins.data],
  );
  const rows = useMemo(
    () =>
      sortPeopleRows(
        (logins.data ?? []).map((login) => resolveLoginRow(login, employees, drafts[loginKey(login)])),
      ),
    [logins.data, employees, drafts],
  );
  const optionsByLogin = useMemo(() => employeeOptionsByLogin(employees, rows), [employees, rows]);
  const showPosBadge = useMemo(() => hasBothPos(logins.data ?? []), [logins.data]);
  const scheduledByLogin = useMemo(() => {
    const names = new Map(employees.map((employee) => [employee.id, employee.name]));
    return new Map((logins.data ?? []).map((login) => [loginKey(login), scheduledChangeText(login, names)]));
  }, [employees, logins.data]);

  const setDraft = useCallback((posId: string, draft: LoginDraft | null) => {
    setDrafts((prev) => {
      const next = { ...prev };
      if (draft) next[posId] = draft;
      else delete next[posId];
      return next;
    });
  }, []);

  const setSaving = useCallback((posId: string, on: boolean) => {
    setSavingIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(posId);
      else next.delete(posId);
      return next;
    });
  }, []);

  const save = useCallback(
    async (link: PosLinkInput, seen: PosLogin) => {
      const posId = loginKey(link);
      setSaving(posId, true);
      try {
        await saveLink.mutateAsync({ links: [link], known: [seen] });
        toast({ title: 'Match saved' });
        return 'saved';
      } catch (error) {
        toast({
          title: 'The match was not saved',
          description: error instanceof Error ? error.message : 'Try again.',
          variant: 'destructive',
        });
        return error instanceof CommissionSaveConflictError ? 'conflict' : 'failed';
      } finally {
        // The saved link (or the old one after an error) is now the source of the row.
        setDraft(posId, null);
        setSaving(posId, false);
      }
    },
    [saveLink, setDraft, setSaving, toast],
  );

  const handleChange = useCallback(
    (posId: string, change: LoginDraft) => {
      const login = loginsById.get(posId);
      if (!login) return;
      const draft = { ...drafts[posId], ...change };
      const plan = planPeopleChange(login, employees, draft);
      if (plan.kind === 'none') setDraft(posId, null);
      else if (plan.kind === 'draft') setDraft(posId, draft);
      else if (plan.kind === 'save') void save(plan.link, login);
      else setPending({ change: plan.change, seen: login });
    },
    [loginsById, drafts, employees, setDraft, save],
  );

  const handleDialogSave = useCallback(
    async (link: PosLinkInput, seen: PosLogin) => {
      // After a conflict, the dialog closes too: the row shows the latest
      // values, and the manager checks them. After another error, the
      // dialog stays open for a new try.
      if ((await save(link, seen)) !== 'failed') setPending(null);
    },
    [save],
  );

  if (logins.isLoading || employeesLoading) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading POS names">
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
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
      <div className="space-y-3">
        {toastNoAccess && <ToastNoAccessNote />}
        <p className="text-[13px] text-muted-foreground">
          {toastConnected ? 'No Toast sales with a server yet.' : `No POS names sold items ${windowLabel}.`}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {toastNoAccess && <ToastNoAccessNote />}
      <p className="text-[13px] text-muted-foreground">
        Match each POS name to an employee. Turn off the switch for a person who does not earn commission.
      </p>
      <div className="space-y-3">
        {rows.map((row) => {
          const key = loginKey(row.login);
          return (
            <PeopleRow
              key={key}
              row={row}
              windowLabel={windowLabel}
              scheduled={scheduledByLogin.get(key) ?? null}
              options={optionsByLogin.get(key) ?? []}
              saving={savingIds.has(key)}
              canEdit={canEdit}
              showPosBadge={showPosBadge}
              onChange={handleChange}
            />
          );
        })}
      </div>
      {pending && (
        <LinkChangeDialog
          key={loginKey(pending.change)}
          change={pending.change}
          today={today}
          saving={savingIds.has(loginKey(pending.change))}
          onSave={(link) => void handleDialogSave(link, pending.seen)}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}
