import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { FileText } from 'lucide-react';
import {
  type SharedStatementUpload,
  useMoveStatementUpload,
  useSharedStatementUploads,
  useStatementMovePreview,
} from '@/hooks/useStatementUploads';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

import { BankDialogShell, GHOST_BUTTON_CLASS } from './BankDialogShell';
import { StatementAccountSelect } from './StatementAccountSelect';

interface MoveStatementUploadsDialogProps {
  restaurantId: string;
  onClose: () => void;
}

/** Older PDF imports share one bank row. The owner chooses the account of each. */
export function MoveStatementUploadsDialog({ restaurantId, onClose }: MoveStatementUploadsDialogProps) {
  const { data: uploads = [], isLoading, error } = useSharedStatementUploads(restaurantId);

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
        <UploadRow key={upload.upload_id} restaurantId={restaurantId} upload={upload} />
      ))}
    </BankDialogShell>
  );
}

/** The user chooses the account, reads the preview, and then moves the lines. */
function UploadRow({ restaurantId, upload }: { restaurantId: string; upload: SharedStatementUpload }) {
  const [bankId, setBankId] = useState('');
  const { data: preview, isLoading, isFetching, error } = useStatementMovePreview(upload.upload_id, bankId);
  const move = useMoveStatementUpload();
  const problems = preview?.problems ?? [];

  return (
    <div className="p-3 rounded-lg border border-border/40 space-y-3">
      <p className="text-[14px] font-medium text-foreground">{upload.bank_name || upload.file_name}</p>
      <p className="text-[13px] text-muted-foreground">{upload.file_name} · {upload.line_count} transactions</p>
      <StatementAccountSelect
        id={`upload-${upload.upload_id}`}
        restaurantId={restaurantId}
        value={bankId}
        suggestedName={upload.bank_name}
        onChange={setBankId}
      />
      {isLoading && <Skeleton className="h-8 w-full" />}
      {error && <p className="text-[13px] text-destructive" role="alert">The preview did not load. {error.message}</p>}
      {problems.length > 0 && (
        <div className="space-y-1" role="alert">
          <p className="text-[13px] font-medium text-foreground">
            {problems.length} transactions stop the move. Correct them first.
          </p>
          <ul className="max-h-40 overflow-y-auto space-y-1">
            {problems.map((line) => (
              <li key={line.bank_transaction_id} className="text-[13px] text-muted-foreground">
                {formatDateOnly(line.transaction_date.slice(0, 10))} {line.description} {formatCurrency(line.amount)} · {line.problem}
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview && problems.length === 0 && (
        <>
          <p className="text-[13px] text-muted-foreground">
            {preview.line_count} transactions move, net {formatCurrency(preview.total)}.
          </p>
          <Button
            variant="outline"
            className="h-8 px-3 rounded-lg text-[13px] font-medium"
            disabled={isFetching || move.isPending}
            onClick={() => move.mutate({ uploadId: upload.upload_id, bankId, token: preview.token })}
          >
            {move.isPending ? 'Moving...' : `Move ${preview.line_count} transactions`}
          </Button>
        </>
      )}
    </div>
  );
}
