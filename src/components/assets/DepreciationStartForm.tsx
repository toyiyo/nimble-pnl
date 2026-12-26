import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { GHOST_BUTTON, TextField } from '@/components/assets/LedgerFormParts';
import { useSetDepreciationBasis } from '@/hooks/useAssetLedger';
import { parseMoney } from '@/lib/loanPaymentSplit';
import type { Asset } from '@/types/assets';

/** The first day of use, and the depreciation from before the books. Only before the first entry. */
export function DepreciationStartForm({ asset }: Readonly<{ asset: Asset }>) {
  const save = useSetDepreciationBasis();
  const [inService, setInService] = useState(asset.in_service_date ?? asset.purchase_date);
  const [fromMonth, setFromMonth] = useState(asset.depreciation_from_month?.slice(0, 7) ?? '');
  const [earlier, setEarlier] = useState(asset.accumulated_depreciation > 0 ? asset.accumulated_depreciation.toFixed(2) : '');
  const amount = parseMoney(earlier);

  return (
    <form
      className="rounded-xl border border-border/40 bg-muted/30 p-4 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (amount === null) return;
        save.mutate({
          assetId: asset.id,
          inServiceDate: inService || null,
          fromMonth: fromMonth ? `${fromMonth}-01` : null,
          accumulated: amount,
        });
      }}
    >
      <h3 className="text-[13px] font-semibold text-foreground">Start of depreciation</h3>
      <TextField id="in-service-date" label="First day of use" type="date" value={inService} onChange={setInService} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="depreciation-from" label="First month in these books" type="month" value={fromMonth} onChange={setFromMonth}
          hint="Only for equipment from before the books."
        />
        <TextField id="earlier-depreciation" label="Earlier depreciation" money value={earlier} onChange={setEarlier} hint="The amount before that month." />
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="outline" className={GHOST_BUTTON} disabled={amount === null || save.isPending}>Save start</Button>
      </div>
    </form>
  );
}
