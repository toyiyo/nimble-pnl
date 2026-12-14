import { memo, useCallback, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { Check } from 'lucide-react';

import { useEmployees } from '@/hooks/useEmployees';
import { usePosLogins, useSavePosLink } from '@/hooks/useCommissions';
import { useToast } from '@/hooks/use-toast';

import type { PosLinkInput } from '@/hooks/useCommissions';

import { recentSalesRange } from '@/lib/commissions/itemRules';
import {
  employeeOptionsForLogin,
  resolveLoginRow,
  type EmployeeOption,
  type LoginDraft,
  type LoginMatchRow,
} from '@/lib/commissions/loginMatch';
import { planPeopleChange, sortPeopleRows, type PendingLinkChange } from '@/lib/commissions/peopleTab';

import { EmployeeCombobox } from './EmployeeCombobox';
import { LinkChangeDialog } from './LinkChangeDialog';

interface PeopleTabProps {
  restaurantId: string | undefined;
  /** The restaurant business date of today. */
  today: string;
  canEdit: boolean;
}

interface PeopleRowProps {
  row: LoginMatchRow;
  options: readonly EmployeeOption[];
  saving: boolean;
  canEdit: boolean;
  onChange: (posEmployeeId: string, change: LoginDraft) => void;
}

/** One POS name on the People tab: the employee, the suggestion and the switch (D9). */
const PeopleRow = memo(function PeopleRow({ row, options, saving, canEdit, onChange }: Readonly<PeopleRowProps>) {
  const posId = row.login.pos_employee_id;
  const baseId = `people-${posId.replace(/[^a-zA-Z0-9]+/g, '-')}`;
  const switchId = `${baseId}-earns`;
  const disabled = !canEdit || saving;
  const sold = row.login.line_count;

  return (
    <div className="flex flex-col gap-3 p-4 rounded-xl border border-border/40 bg-background sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-foreground">
          {row.name} <span className="text-[13px] font-normal text-muted-foreground">· Focus #{posId}</span>
        </p>
        <p className="text-[13px] text-muted-foreground">
          {sold} {sold === 1 ? 'sale' : 'sales'} in 30 days
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-full sm:w-[220px]">
          <EmployeeCombobox
            id={`${baseId}-employee`}
            options={options}
            value={row.employeeId}
            onChange={(employeeId) => onChange(posId, { employeeId })}
            disabled={disabled}
            ariaLabel={`Employee for ${row.name}`}
          />
        </div>
        {row.showSuggested && (
          <>
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">Suggested</span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => onChange(posId, {})}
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
            onCheckedChange={(checked) => onChange(posId, { earnsCommission: checked })}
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

/**
 * The People tab (D9, U9): one row for each POS name of the last 30 days.
 * The first save of a name saves at once. A later change asks for "Starts on".
 */
export function PeopleTab({ restaurantId, today, canEdit }: Readonly<PeopleTabProps>) {
  const { toast } = useToast();
  const since = recentSalesRange(today).start;
  const logins = usePosLogins(restaurantId, since);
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
  const [pending, setPending] = useState<PendingLinkChange | null>(null);

  const loginsById = useMemo(
    () => new Map((logins.data ?? []).map((login) => [login.pos_employee_id, login])),
    [logins.data],
  );
  const rows = useMemo(
    () =>
      sortPeopleRows(
        (logins.data ?? []).map((login) => resolveLoginRow(login, employees, drafts[login.pos_employee_id])),
      ),
    [logins.data, employees, drafts],
  );
  // One stable options array per row, so the memo rows do not render again for no change.
  const optionsByLogin = useMemo(() => {
    const active = employeeOptionsForLogin(employees, null);
    return new Map(
      rows.map((row) => {
        const linked = employeeOptionsForLogin(employees, row.employeeId);
        return [row.login.pos_employee_id, linked.length === active.length ? active : linked];
      }),
    );
  }, [employees, rows]);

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
    async (link: PosLinkInput) => {
      const posId = link.pos_employee_id;
      setSaving(posId, true);
      try {
        await saveLink.mutateAsync(link);
        toast({ title: 'Match saved' });
        return true;
      } catch (error) {
        toast({
          title: 'The match was not saved',
          description: error instanceof Error ? error.message : 'Try again.',
          variant: 'destructive',
        });
        return false;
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
      else if (plan.kind === 'save') void save(plan.link);
      else setPending(plan.change);
    },
    [loginsById, drafts, employees, setDraft, save],
  );

  const handleDialogSave = useCallback(
    async (link: PosLinkInput) => {
      if (await save(link)) setPending(null);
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
      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted-foreground">
        <p role="alert">The POS names could not load.</p>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            void logins.refetch();
            void refetchEmployees();
          }}
          className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          Try again
        </Button>
      </div>
    );
  }

  if (rows.length === 0) {
    return <p className="text-[13px] text-muted-foreground">No POS names sold items in the last 30 days.</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">
        Match each POS name to an employee. Turn off the switch for a person who does not earn commission.
      </p>
      <div className="space-y-3">
        {rows.map((row) => (
          <PeopleRow
            key={row.login.pos_employee_id}
            row={row}
            options={optionsByLogin.get(row.login.pos_employee_id) ?? []}
            saving={savingIds.has(row.login.pos_employee_id)}
            canEdit={canEdit}
            onChange={handleChange}
          />
        ))}
      </div>
      {pending && (
        <LinkChangeDialog
          key={pending.pos_employee_id}
          change={pending}
          today={today}
          saving={savingIds.has(pending.pos_employee_id)}
          onSave={(link) => void handleDialogSave(link)}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}
