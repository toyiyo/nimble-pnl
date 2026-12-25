import { useState } from 'react';

import { Link2 } from 'lucide-react';

import { BankLineField } from '@/components/assets/BankLineField';
import { ChoiceField, LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { parseMoney, toCents } from '@/lib/loanPaymentSplit';
import { formatAssetCurrency } from '@/types/assets';
import type { AssetLedgerStatus, BankLine } from '@/hooks/useAssetLedger';

const NO_ASSET = 'none';

interface AssetPurchaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  asset: AssetLedgerStatus;
  assets: readonly AssetLedgerStatus[];
  onSave: (purchase: { transactionId: string; lines: { asset_id: string; amount: number }[] }) => Promise<unknown>;
  isSaving: boolean;
}

/** Link one bank line to one asset, or to two assets from the same purchase. */
export function AssetPurchaseDialog({ open, onOpenChange, restaurantId, asset, assets, onSave, isSaving }: Readonly<AssetPurchaseDialogProps>) {
  const [line, setLine] = useState<BankLine | null>(null);
  const [otherId, setOtherId] = useState(NO_ASSET);
  const [otherAmount, setOtherAmount] = useState('');
  const missing = (toCents(asset.purchase_cost) - toCents(asset.linked_amount)) / 100;
  const second = otherId === NO_ASSET ? 0 : parseMoney(otherAmount) ?? 0;
  const first = line ? (toCents(line.amount) - toCents(second)) / 100 : 0;
  const canSubmit = !!line && first > 0 && (otherId === NO_ASSET || second > 0);

  return (
    <LedgerDialog
      open={open} onOpenChange={onOpenChange} icon={Link2} title={`Find the purchase of ${asset.asset_name}`}
      description={`Cost with no entry: ${formatAssetCurrency(missing)}`} submitLabel="Post purchase"
      canSubmit={canSubmit} isSaving={isSaving}
      onSubmit={async () => {
        try {
          await onSave({
            transactionId: line?.transaction_id ?? '',
            lines: [{ asset_id: asset.asset_id, amount: first }, ...(second > 0 ? [{ asset_id: otherId, amount: second }] : [])],
          });
          onOpenChange(false);
        } catch {
          // The mutation shows the message.
        }
      }}
    >
      <BankLineField
        id="purchase-line" label="Bank line" restaurantId={restaurantId} direction="out" value={line} onChange={setLine}
        amount={missing} accountId={asset.asset_account_id}
      />
      <ChoiceField
        id="purchase-other" label="Second asset in this purchase" value={otherId} onChange={setOtherId}
        options={[{ value: NO_ASSET, label: 'None' }, ...assets
          .filter((a) => a.asset_id !== asset.asset_id && a.asset_account_id)
          .map((a) => ({ value: a.asset_id, label: a.asset_name }))]}
      />
      {otherId !== NO_ASSET && (
        <TextField id="purchase-other-amount" label="Amount for the second asset" money value={otherAmount} onChange={setOtherAmount} />
      )}
      {line && (
        <p className="text-[14px] font-medium text-foreground">{formatAssetCurrency(first)} goes to the asset account of {asset.asset_name}.</p>
      )}
    </LedgerDialog>
  );
}
