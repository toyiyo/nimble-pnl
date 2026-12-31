import { Button } from '@/components/ui/button';

import { ArrowLeftRight, Loader2, Undo2 } from 'lucide-react';

import { useBankTransferMutations } from '@/hooks/useBankTransfers';

import type { BankTransaction } from '@/hooks/useBankTransactions';

interface AutoTransferPanelProps {
  transaction: Pick<BankTransaction, 'id' | 'description' | 'is_reconciled'>;
  reason: string;
  onDone?: () => void;
}

/** A transfer that the app recorded. The person can undo it, and the app then leaves the pair alone. */
export function AutoTransferPanel({ transaction, reason, onDone }: Readonly<AutoTransferPanelProps>) {
  const { undo } = useBankTransferMutations();

  return (
    <section aria-label="Recorded automatically" className="p-3 rounded-lg bg-muted/30 border border-border/40 space-y-2">
      <div className="flex items-start gap-2">
        <ArrowLeftRight className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium text-foreground">Recorded automatically</p>
          <p className="text-[13px] text-muted-foreground break-words">{reason}</p>
          <p className="text-[13px] text-muted-foreground">
            {transaction.is_reconciled
              ? 'This transaction is reconciled, so you cannot undo the transfer here.'
              : 'If this is not a transfer, undo it. The app does not record these two transactions again.'}
          </p>
        </div>
      </div>
      {!transaction.is_reconciled && (
        <Button
          variant="outline"
          onClick={() => undo.mutate({ transactionId: transaction.id, reason: 'Undo by the user' }, { onSuccess: onDone })}
          disabled={undo.isPending}
          aria-label={`Undo the automatic transfer: ${transaction.description}`}
          className="w-full h-9 px-4 rounded-lg text-[13px] font-medium"
        >
          {undo.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" /> : <Undo2 className="h-4 w-4 mr-2" aria-hidden="true" />}
          Undo this transfer
        </Button>
      )}
    </section>
  );
}
