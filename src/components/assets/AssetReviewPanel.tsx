import { useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { AssetPurchaseDialog } from '@/components/assets/AssetPurchaseDialog';
import { useAssetLedger } from '@/hooks/useAssetLedger';
import { formatDay } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { AssetLedgerStatus } from '@/hooks/useAssetLedger';

const ROW = 'flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between';

interface AssetReviewPanelProps {
  restaurantId: string;
  canEdit: boolean;
}

export function AssetReviewPanel({ restaurantId, canEdit }: Readonly<AssetReviewPanelProps>) {
  const { status, wrongPurchases, isLoading, error, recordPurchase, moveToAccount } = useAssetLedger(restaurantId);
  const [linking, setLinking] = useState<AssetLedgerStatus | null>(null);

  if (isLoading) return <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>;
  if (error) return <p role="alert" className="text-[14px] text-destructive">The review list did not load. {error.message}</p>;

  const notLinked = status.filter((asset) => asset.linked_amount < asset.purchase_cost);

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-label="Purchases in accumulated depreciation">
        <div>
          <h2 className="text-[17px] font-semibold text-foreground">Purchases in accumulated depreciation</h2>
          <p className="text-[13px] text-muted-foreground">
            Accumulated depreciation holds the value that equipment lost. A purchase belongs to the equipment account.
          </p>
        </div>
        {wrongPurchases.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/40 p-6 text-center text-[14px] text-muted-foreground">No purchase has this category.</p>
        ) : (
          <ul className="divide-y divide-border/40 rounded-xl border border-border/40">
            {wrongPurchases.map((p) => (
              <li key={p.split_id ?? p.transaction_id} className={ROW}>
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground truncate">{p.description}</p>
                  <p className="text-[13px] text-muted-foreground">{formatDay(p.transaction_date)}, {p.account_name}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[14px] tabular-nums">{formatAssetCurrency(p.amount)}</span>
                  {canEdit && !p.is_split && p.suggested_account_id ? (
                    <Button
                      variant="outline" size="sm" disabled={moveToAccount.isPending}
                      onClick={() => moveToAccount.mutate({ transactionId: p.transaction_id, accountId: p.suggested_account_id })}
                    >
                      Move to {p.suggested_account_name}
                    </Button>
                  ) : (
                    <Button asChild variant="outline" size="sm"><Link to="/banking">Open Banking</Link></Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3" aria-label="Equipment with no purchase entry">
        <div>
          <h2 className="text-[17px] font-semibold text-foreground">Equipment with no purchase entry</h2>
          <p className="text-[13px] text-muted-foreground">
            Link each asset to the bank line that paid for it. If the lender paid, use Record a draw in Loans. Equipment from
            before the books is part of the opening balance.
          </p>
        </div>
        {notLinked.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/40 p-6 text-center text-[14px] text-muted-foreground">Each asset has a purchase entry.</p>
        ) : (
          <ul className="divide-y divide-border/40 rounded-xl border border-border/40">
            {notLinked.map((asset) => (
              <li key={asset.asset_id} className={ROW}>
                <div>
                  <p className="text-[14px] font-medium text-foreground">{asset.asset_name}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {formatDay(asset.purchase_date)}. {formatAssetCurrency(asset.linked_amount)} of {formatAssetCurrency(asset.purchase_cost)} has an entry
                  </p>
                </div>
                {canEdit && (asset.has_asset_account ? (
                  <Button variant="outline" size="sm" aria-label={`Find the purchase of ${asset.asset_name}`} onClick={() => setLinking(asset)}>Find purchase</Button>
                ) : (
                  <span className="text-[13px] text-muted-foreground">Set the asset account first</span>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>

      {linking && (
        <AssetPurchaseDialog
          open onOpenChange={(open) => !open && setLinking(null)} restaurantId={restaurantId} asset={linking} assets={status}
          onSave={recordPurchase.mutateAsync} isSaving={recordPurchase.isPending}
        />
      )}
    </div>
  );
}
