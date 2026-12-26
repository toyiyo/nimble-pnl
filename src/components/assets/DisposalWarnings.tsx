import { useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';

import { FileWarning } from 'lucide-react';

import { ChoiceField, LedgerDialog } from '@/components/assets/LedgerFormParts';
import { useDisposalEntries, useDisposalWarnings, useResolveDisposal } from '@/hooks/useAssetLedger';
import { formatDay } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { DisposalWarning } from '@/hooks/useAssetLedger';

const NOT_IN_BOOKS = 'none';

function DisposalEntryDialog({ asset, onOpenChange }: Readonly<{ asset: DisposalWarning; onOpenChange: (open: boolean) => void }>) {
  const { data = [], isLoading, error } = useDisposalEntries(asset.asset_id);
  const resolve = useResolveDisposal();
  const [choice, setChoice] = useState('');
  return (
    <LedgerDialog
      open onOpenChange={onOpenChange} icon={FileWarning} title={`Disposal of ${asset.asset_name}`}
      description={`Cost ${formatAssetCurrency(asset.cost)}, depreciation ${formatAssetCurrency(asset.accumulated_depreciation)}, net value ${formatAssetCurrency(asset.net_value)}`}
      submitLabel="Link entry" canSubmit={choice !== ''} isSaving={resolve.isPending}
      onSubmit={async () => {
        try {
          await resolve.mutateAsync({ assetId: asset.asset_id, entryId: choice === NOT_IN_BOOKS ? undefined : choice });
          onOpenChange(false);
        } catch {
          // The mutation shows the message.
        }
      }}
    >
      <p className="text-[13px] text-muted-foreground">
        First post the open months of this asset in Monthly entries. Then make a <Link to="/journal-entries" className="underline">journal entry</Link>: debit accumulated depreciation, credit
        the equipment account for the cost, and put the difference and the sale amount on the accounts that you choose. Select it here.
      </p>
      <ChoiceField
        id="disposal-entry" label="Journal entry" value={choice} onChange={setChoice}
        placeholder={isLoading ? 'Loading' : 'Select the entry'}
        options={[
          ...data.map((e) => ({ value: e.journal_entry_id, label: `${formatDay(e.entry_date)} ${formatAssetCurrency(e.credit)} ${e.description}` })),
          { value: NOT_IN_BOOKS, label: 'The books never had this asset' },
        ]}
      />
      {error && <p role="alert" className="text-[13px] text-destructive">The entries did not load. {error.message}</p>}
    </LedgerDialog>
  );
}

/** A disposal posts no entry, so the owner must make one. */
export function DisposalWarnings({ restaurantId, canEdit }: Readonly<{ restaurantId: string; canEdit: boolean }>) {
  const { data = [], error } = useDisposalWarnings(restaurantId);
  const [linking, setLinking] = useState<DisposalWarning | null>(null);

  if (error) return <p role="alert" className="text-[13px] text-destructive">The disposal list did not load. {error.message}</p>;
  if (data.length === 0) return null;

  return (
    <section aria-label="Disposals with no journal entry" className="rounded-xl border border-amber-500/20 bg-amber-500/10">
      <div className="px-4 py-3">
        <h3 className="text-[13px] font-semibold text-foreground">Disposals with no journal entry ({data.length})</h3>
        <p className="text-[13px] text-muted-foreground">These assets are still on the balance sheet. The app does not make this entry.</p>
      </div>
      <ul className="divide-y divide-amber-500/20 border-t border-amber-500/20">
        {data.map((asset) => (
          <li key={asset.asset_id} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <span className="min-w-0 text-[14px] text-foreground">
              {asset.asset_name}
              <span className="block text-[13px] text-muted-foreground">
                {formatDay(asset.disposal_date)}. Net value {formatAssetCurrency(asset.net_value)}
              </span>
            </span>
            {canEdit && (
              <Button variant="outline" size="sm" aria-label={`Link the entry of ${asset.asset_name}`} onClick={() => setLinking(asset)}>
                Link entry
              </Button>
            )}
          </li>
        ))}
      </ul>
      {linking && <DisposalEntryDialog key={linking.asset_id} asset={linking} onOpenChange={(open) => !open && setLinking(null)} />}
    </section>
  );
}
