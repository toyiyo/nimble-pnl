import { useState } from 'react';

import { Link2 } from 'lucide-react';

import { BankLineField } from '@/components/assets/BankLineField';
import { ChoiceField, LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { useOpenBankLines } from '@/hooks/useAssetLedger';
import { parseMoney } from '@/lib/loanPaymentSplit';
import { formatAssetCurrency } from '@/types/assets';
import type { AssetLedgerStatus } from '@/hooks/useAssetLedger';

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
  const { data: bankLines = [], isLoading, error } = useOpenBankLines(restaurantId, 'out', open);
  const [lineId, setLineId] = useState('');
  const [otherId, setOtherId] = useState(NO_ASSET);
  const [otherAmount, setOtherAmount] = useState('');
  const missing = asset.purchase_cost - asset.linked_amount;

  // The lines with the same amount as the cost come first.
  const lines = [...bankLines].sort((a, b) => Number(-b.amount === missing) - Number(-a.amount === missing));
  const line = bankLines.find((l) => l.id === lineId);
  const second = otherId === NO_ASSET ? 0 : parseMoney(otherAmount) ?? 0;
  const first = line ? (Math.round(-line.amount * 100) - Math.round(second * 100)) / 100 : 0;
  const canSubmit = !!line && first > 0 && (otherId === NO_ASSET || second > 0);

  return (
    <LedgerDialog
      open={open} onOpenChange={onOpenChange} icon={Link2} title={`Find the purchase of ${asset.asset_name}`}
      description={`Cost with no entry: ${formatAssetCurrency(missing)}`} submitLabel="Post purchase"
      canSubmit={canSubmit} isSaving={isSaving}
      onSubmit={async () => {
        try {
          await onSave({
            transactionId: lineId,
            lines: [{ asset_id: asset.asset_id, amount: first }, ...(second > 0 ? [{ asset_id: otherId, amount: second }] : [])],
          });
          onOpenChange(false);
        } catch {
          // The mutation shows the message.
        }
      }}
    >
      {error && <p role="alert" className="text-[13px] text-destructive">The bank lines did not load. {error.message}</p>}
      <BankLineField id="purchase-line" label="Bank line" value={lineId} onChange={setLineId} lines={lines} isLoading={isLoading} />
      <ChoiceField
        id="purchase-other" label="Second asset in this purchase" value={otherId} onChange={setOtherId}
        options={[{ value: NO_ASSET, label: 'None' }, ...assets
          .filter((a) => a.asset_id !== asset.asset_id && a.has_asset_account)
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
