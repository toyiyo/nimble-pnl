import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { FileText } from 'lucide-react';
import { useMoveStatementUpload, useSharedStatementUploads } from '@/hooks/useStatementUploads';

import { BankDialogShell, GHOST_BUTTON_CLASS } from './BankDialogShell';
import { StatementAccountSelect } from './StatementAccountSelect';

interface MoveStatementUploadsDialogProps {
  restaurantId: string;
  onClose: () => void;
}

/** Older PDF imports share one bank row. The owner chooses the account of each. */
export function MoveStatementUploadsDialog({ restaurantId, onClose }: MoveStatementUploadsDialogProps) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const { data: uploads = [], isLoading, error } = useSharedStatementUploads(restaurantId);
  const move = useMoveStatementUpload();

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={FileText}
      title="Choose the account of each upload"
      description="Older PDF statements share one row. Give each statement its own bank account."
      footer={<Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Close</Button>}
    >
      {isLoading && <Skeleton className="h-24 w-full" />}
      {error && <p className="text-[13px] text-destructive" role="alert">The uploads did not load. Close and try again.</p>}
      {!isLoading && !error && uploads.length === 0 && (
        <p className="text-[14px] text-foreground">Each upload has an account.</p>
      )}
      {uploads.map((upload) => (
        <div key={upload.upload_id} className="p-3 rounded-lg border border-border/40 space-y-3">
          <p className="text-[14px] font-medium text-foreground">{upload.bank_name || upload.file_name}</p>
          <p className="text-[13px] text-muted-foreground">{upload.file_name} · {upload.line_count} transactions</p>
          <StatementAccountSelect
            id={`upload-${upload.upload_id}`}
            restaurantId={restaurantId}
            value={choices[upload.upload_id] ?? ''}
            suggestedName={upload.bank_name}
            onChange={(bankId) => setChoices((current) => ({ ...current, [upload.upload_id]: bankId }))}
          />
          <Button
            variant="outline"
            className="h-8 px-3 rounded-lg text-[13px] font-medium"
            disabled={!choices[upload.upload_id] || move.isPending}
            onClick={() => move.mutate({ uploadId: upload.upload_id, bankId: choices[upload.upload_id] })}
          >
            Move {upload.line_count} transactions
          </Button>
        </div>
      ))}
    </BankDialogShell>
  );
}
