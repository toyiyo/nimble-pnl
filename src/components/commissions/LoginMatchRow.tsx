import { memo } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

import { Check } from 'lucide-react';

import type { EmployeeOption, LoginMatchRow as LoginMatchRowState } from '@/lib/commissions/loginMatch';

import { loginKey, posLoginTag } from '@/lib/commissions/loginKey';

import { EmployeeCombobox } from './EmployeeCombobox';
import { PosLoginTag } from './PosLoginTag';

interface LoginMatchRowProps {
  row: LoginMatchRowState;
  options: readonly EmployeeOption[];
  saving: boolean;
  canEdit: boolean;
  showPosBadge: boolean;
  onEmployeeChange: (key: string, employeeId: string | null) => void;
  onEarnsChange: (key: string, earns: boolean) => void;
  onConfirm: (row: LoginMatchRowState) => void;
}

/** One POS login in setup step 2: the employee, the switch and "Confirm" (D9). */
export const LoginMatchRow = memo(function LoginMatchRow({
  row,
  options,
  saving,
  canEdit,
  showPosBadge,
  onEmployeeChange,
  onEarnsChange,
  onConfirm,
}: Readonly<LoginMatchRowProps>) {
  const key = loginKey(row.login);
  const baseId = `login-${key.replace(/[^a-zA-Z0-9]+/g, '-')}`;
  const switchId = `${baseId}-earns`;

  return (
    <div className="space-y-3 p-4 rounded-xl border border-border/40 bg-background">
      <p className="text-[14px] font-medium text-foreground">
        {row.name} <PosLoginTag login={row.login} showBadge={showPosBadge} />
      </p>
      <p className="text-[13px] text-muted-foreground">
        {row.login.line_count} {row.login.line_count === 1 ? 'sale' : 'sales'}
        {row.login.last_sale_date ? `, last on ${row.login.last_sale_date}` : ''}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[200px] flex-1">
          <EmployeeCombobox
            id={`${baseId}-employee`}
            options={options}
            value={row.employeeId}
            onChange={(employeeId) => onEmployeeChange(key, employeeId)}
            disabled={!canEdit || saving}
            ariaLabel={`Employee for ${row.name} (${posLoginTag(row.login)})`}
          />
        </div>
        {row.showSuggested && (
          <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">Suggested</span>
        )}
        {row.isSaved ? (
          <span className="inline-flex items-center gap-1 text-[13px] text-muted-foreground">
            <Check className="h-4 w-4" aria-hidden="true" />
            Saved
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => onConfirm(row)}
            disabled={!canEdit || saving || !row.canConfirm}
            aria-label={`Confirm the match for ${row.name}`}
            className="h-9 px-4 rounded-lg text-[13px] font-medium"
          >
            {saving ? 'Saving…' : 'Confirm'}
          </Button>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Label htmlFor={switchId} className="text-[13px] text-muted-foreground">
          Pays commission for {row.name}
        </Label>
        <Switch
          id={switchId}
          checked={row.earnsCommission}
          onCheckedChange={(checked) => onEarnsChange(key, checked)}
          disabled={!canEdit || saving}
          className="data-[state=checked]:bg-foreground"
        />
      </div>
    </div>
  );
});
