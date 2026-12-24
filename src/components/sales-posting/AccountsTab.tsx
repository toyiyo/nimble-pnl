import { SearchableAccountSelector } from '@/components/banking/SearchableAccountSelector';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { usePosTenderNames, useSalesPostingAccounts } from '@/hooks/useSalesPosting';
import { sourceLabel, TENDER_KIND_LABELS, type TenderKind } from '@/lib/salesPostingUi';

type AccountRow = NonNullable<ReturnType<typeof useSalesPostingAccounts>['data']>[number];
type TenderRow = NonNullable<ReturnType<typeof usePosTenderNames>['data']>[number];

/** A register that sends no payments has one kind for the full day. */
const FULL_DAY_KINDS: ReadonlySet<string> = new Set(['card', 'cash', 'delivery']);

interface AccountsTabProps {
  accounts: AccountRow[];
  tenders: TenderRow[];
  canEdit: boolean;
  isSaving: boolean;
  onSaveAccounts: (inputs: { role: string; qualifier: string; account_id: string }[]) => void;
  onAddAccount: (input: { role: string; qualifier: string }) => void;
  onSaveTender: (input: { pos_source: string; tender_name: string; kind: TenderKind }) => void;
}

export function AccountsTab({
  accounts, tenders, canEdit, isSaving, onSaveAccounts, onAddAccount, onSaveTender,
}: Readonly<AccountsTabProps>) {
  const suggestions = accounts.filter((row) => !row.account_id && row.suggested_account_id);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border/40 bg-muted/50">
          <h2 className="text-[13px] font-semibold text-foreground">Accounts</h2>
          {canEdit && suggestions.length > 0 && (
            <Button
              variant="outline"
              className="h-9 px-4 rounded-lg text-[13px] font-medium"
              disabled={isSaving}
              onClick={() =>
                onSaveAccounts(
                  suggestions.map(({ role, qualifier, suggested_account_id }) => ({
                    role, qualifier, account_id: suggested_account_id,
                  })),
                )
              }
            >
              Use {suggestions.length} suggested
            </Button>
          )}
        </div>
        <ul className="divide-y divide-border/40">
          {accounts.map((row) => {
            const triggerId = `account-${row.role}-${row.qualifier}`;
            return (
              <li key={triggerId} className="grid gap-2 p-4 sm:grid-cols-2 sm:items-center">
                <label htmlFor={triggerId} className="text-[14px] font-medium text-foreground">
                  {row.sort_order >= 100 ? `Sales: ${row.label}` : row.label}
                  {row.sort_order >= 100 && !row.account_id && (
                    <span className="block text-[13px] font-normal text-muted-foreground">Uses the Sales account</span>
                  )}
                </label>
                <div className="flex items-center gap-2 min-w-0">
                  <SearchableAccountSelector
                    value={row.account_id ?? undefined}
                    onValueChange={(accountId) =>
                      onSaveAccounts([{ role: row.role, qualifier: row.qualifier, account_id: accountId }])
                    }
                    filterByTypes={row.allowed_types}
                    disabled={!canEdit || isSaving}
                    triggerId={triggerId}
                    triggerClassName="h-10 min-w-0 text-[14px] bg-muted/30 border-border/40 rounded-lg"
                  />
                  {canEdit && row.can_add && !row.account_id && !row.suggested_account_id && (
                    <Button
                      variant="outline"
                      className="h-10 px-3 rounded-lg text-[13px] font-medium shrink-0"
                      disabled={isSaving}
                      onClick={() => onAddAccount({ role: row.role, qualifier: row.qualifier })}
                      aria-label={`Add an account for ${row.label}`}
                    >
                      Add
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
        <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
          <h2 className="text-[13px] font-semibold text-foreground">Payment names on the register</h2>
        </div>
        {tenders.length === 0 ? (
          <p className="p-4 text-[13px] text-muted-foreground">The register sent no sales in the last 35 days.</p>
        ) : (
          <ul className="divide-y divide-border/40">
            {tenders.map((row) => {
              const triggerId = `tender-${row.pos_source}-${row.tender_name}`;
              return (
                <li key={triggerId} className="grid gap-2 p-4 sm:grid-cols-2 sm:items-center">
                  <label htmlFor={triggerId} className="text-[14px] font-medium text-foreground">
                    {row.tender_name || 'All payments of the day'}
                    <span className="block text-[13px] font-normal text-muted-foreground">
                      {sourceLabel(row.pos_source)}
                      {!row.tender_name && '. This register sends no payment data.'}
                    </span>
                  </label>
                  <Select
                    value={row.kind ?? ''}
                    onValueChange={(kind) =>
                      onSaveTender({ pos_source: row.pos_source, tender_name: row.tender_name, kind: kind as TenderKind })
                    }
                    disabled={!canEdit || isSaving}
                  >
                    <SelectTrigger id={triggerId} className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                      <SelectValue placeholder="Choose a kind" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TENDER_KIND_LABELS)
                        .filter(([kind]) => row.tender_name !== '' || FULL_DAY_KINDS.has(kind))
                        .map(([kind, label]) => (
                          <SelectItem key={kind} value={kind}>{label}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
