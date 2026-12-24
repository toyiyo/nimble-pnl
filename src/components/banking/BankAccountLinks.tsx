import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

import { Landmark } from 'lucide-react';

import {
  useBankLedgerLinks,
  useLinkBankLedgerAccount,
  type BankLedgerLink,
  type NewAccountKind,
} from '@/hooks/useBankLedgerLinks';
import { useChartOfAccounts, type AccountType } from '@/hooks/useChartOfAccounts';

import { formatBankName } from '@/lib/bankAccountName';

import {
  BankDialogShell,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  GHOST_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
} from './BankDialogShell';
import { BankLedgerRepairDialog } from './BankLedgerRepairDialog';
import { MoveStatementUploadsDialog } from './MoveStatementUploadsDialog';

const NEW_ACCOUNT = 'new';
// The trigger connected_banks_check_ledger_account has the same list. It also
// refuses the old transfer clearing account.
const LINKABLE_SUBTYPES: Partial<Record<AccountType, Array<string | null>>> = {
  asset: ['cash', 'bank', 'other_current_assets', 'other_assets', null],
  liability: ['credit_card', 'other_current_liabilities', 'other_liabilities', null],
};
const KIND_LABELS: Record<NewAccountKind, string> = {
  checking: 'Checking (asset)',
  savings: 'Savings (asset)',
  credit_card: 'Credit card (liability)',
};

interface LinkDialogProps {
  restaurantId: string;
  bank: BankLedgerLink;
  usedAccountIds: Set<string>;
  onClose: () => void;
  onEntriesToMove: () => void;
}

function LinkLedgerAccountDialog({ restaurantId, bank, usedAccountIds, onClose, onEntriesToMove }: LinkDialogProps) {
  const name = formatBankName(bank.institution_name, bank.account_mask);
  const { accounts, loading, error } = useChartOfAccounts(restaurantId);
  const link = useLinkBankLedgerAccount();
  const [choice, setChoice] = useState(bank.ledger_account_id ?? NEW_ACCOUNT);
  // The bank can give the kind. The database then refuses the wrong type.
  const isCard = /credit/i.test(bank.account_kind ?? '');
  const isBank = /^(checking|savings)$/i.test(bank.account_kind ?? '');
  const kinds = (Object.keys(KIND_LABELS) as NewAccountKind[]).filter((key) =>
    key === 'credit_card' ? !isBank : !isCard,
  );
  const [kind, setKind] = useState<NewAccountKind>(isCard ? 'credit_card' : 'checking');
  const [newName, setNewName] = useState(name);

  const options = accounts.filter(
    (account) =>
      account.account_name !== 'Transfer Clearing Account' &&
      !(isCard && account.account_type === 'asset') &&
      !(isBank && account.account_type === 'liability') &&
      LINKABLE_SUBTYPES[account.account_type]?.includes(account.account_subtype) &&
      (account.id === bank.ledger_account_id || !usedAccountIds.has(account.id)),
  );

  const handleSave = () =>
    link.mutate(
      choice === NEW_ACCOUNT
        ? { bankId: bank.connected_bank_id, newAccount: { kind, name: newName.trim() } }
        : { bankId: bank.connected_bank_id, accountId: choice },
      {
        onSuccess: (result) => {
          onClose();
          if (result.entries_to_move > 0) onEntriesToMove();
        },
      },
    );

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={Landmark}
      title="Link to a ledger account"
      description={name}
      footer={
        <>
          <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Cancel</Button>
          <Button
            className={PRIMARY_BUTTON_CLASS}
            disabled={link.isPending || loading || !!error || (choice === NEW_ACCOUNT && !newName.trim())}
            onClick={handleSave}
          >
            {link.isPending ? 'Linking...' : 'Link account'}
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-muted-foreground">
        New transactions use this ledger account. Transactions that are already in your books stay on their account
        until you move them.
      </p>
      <div className="space-y-2">
        <Label htmlFor="ledger-account" className={FIELD_LABEL_CLASS}>Ledger account</Label>
        <Select value={choice} onValueChange={setChoice} disabled={loading}>
          <SelectTrigger id="ledger-account" className={FIELD_CLASS}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NEW_ACCOUNT}>Add a new account</SelectItem>
            {options.map((account) => (
              <SelectItem key={account.id} value={account.id}>{account.account_code} {account.account_name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error && <p className="text-[13px] text-destructive" role="alert">The accounts did not load. Close and try again.</p>}
      </div>
      {choice === NEW_ACCOUNT && (
        <>
          <div className="space-y-2">
            <Label htmlFor="ledger-account-kind" className={FIELD_LABEL_CLASS}>Type</Label>
            <Select value={kind} onValueChange={(value) => setKind(value as NewAccountKind)}>
              <SelectTrigger id="ledger-account-kind" className={FIELD_CLASS}><SelectValue /></SelectTrigger>
              <SelectContent>
                {kinds.map((key) => (
                  <SelectItem key={key} value={key}>{KIND_LABELS[key]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ledger-account-name" className={FIELD_LABEL_CLASS}>Name</Label>
            <Input id="ledger-account-name" className={FIELD_CLASS} value={newName} maxLength={100}
              onChange={(event) => setNewName(event.target.value)} />
          </div>
        </>
      )}
    </BankDialogShell>
  );
}

interface BankAccountLinksProps {
  restaurantId: string | null | undefined;
  isOwner: boolean;
}

/** Shows the ledger account of each bank account and lets the user change it. */
export function BankAccountLinks({ restaurantId, isOwner }: BankAccountLinksProps) {
  const { data: links = [], isLoading, error } = useBankLedgerLinks(restaurantId);
  const [bankToLink, setBankToLink] = useState<BankLedgerLink | null>(null);
  const [showRepair, setShowRepair] = useState(false);
  const [showUploads, setShowUploads] = useState(false);

  if (isLoading) return <Skeleton className="h-24 w-full rounded-xl" />;
  if (error) {
    return <p className="text-[13px] text-destructive" role="alert">The ledger accounts of your banks did not load.</p>;
  }
  const rows = links.filter((link) => link.bank_status !== 'disconnected' || link.ledger_account_id);
  if (!restaurantId || rows.length === 0) return null;

  const usedAccountIds = new Set(
    links.flatMap((link) => (link.ledger_account_id && link.bank_status !== 'disconnected' ? [link.ledger_account_id] : [])),
  );

  return (
    <section className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden" aria-label="Ledger accounts">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50 flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold text-foreground">Ledger accounts</h3>
        <Button variant="ghost" className="h-7 px-2 text-[13px] text-muted-foreground hover:text-foreground"
          onClick={() => setShowRepair(true)}>
          Check past transactions
        </Button>
      </div>
      <ul className="divide-y divide-border/40">
        {rows.map((link) => {
          const name = formatBankName(link.institution_name, link.account_mask);
          const isShared = link.upload_count > 1;
          let detail = 'Not linked. Transactions use the general cash account.';
          if (isShared) detail = `This row holds ${link.upload_count} statement uploads. Choose the account of each upload first.`;
          else if (link.account_name) detail = `${link.account_code} ${link.account_name}`;
          return (
            <li key={link.connected_bank_id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-[14px] font-medium text-foreground truncate">{name}</p>
                <p className="text-[13px] text-muted-foreground">{detail}</p>
                {link.shares_account_with && (
                  <p className="text-[13px] text-muted-foreground">
                    {link.shares_account_with} uses the same account. Check the possible duplicates in For Review.
                  </p>
                )}
              </div>
              {isShared ? (
                isOwner && (
                  <Button variant="outline" className="h-8 px-3 rounded-lg text-[13px] font-medium" onClick={() => setShowUploads(true)}>
                    Choose accounts
                  </Button>
                )
              ) : (
                <Button variant="outline" className="h-8 px-3 rounded-lg text-[13px] font-medium"
                  aria-label={`${link.account_name ? 'Change' : 'Link'} the ledger account of ${name}`}
                  onClick={() => setBankToLink(link)}>
                  {link.account_name ? 'Change' : 'Link'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {bankToLink && (
        <LinkLedgerAccountDialog
          key={bankToLink.connected_bank_id}
          restaurantId={restaurantId}
          bank={bankToLink}
          usedAccountIds={usedAccountIds}
          onClose={() => setBankToLink(null)}
          onEntriesToMove={() => setShowRepair(true)}
        />
      )}
      {showRepair && <BankLedgerRepairDialog restaurantId={restaurantId} isOwner={isOwner} onClose={() => setShowRepair(false)} />}
      {showUploads && <MoveStatementUploadsDialog restaurantId={restaurantId} onClose={() => setShowUploads(false)} />}
    </section>
  );
}
