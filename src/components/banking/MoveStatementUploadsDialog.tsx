import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { FileText } from 'lucide-react';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import type { BankLedgerLink } from '@/hooks/useBankLedgerLinks';

import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';

import { BankDialogShell, GHOST_BUTTON_CLASS } from './BankDialogShell';
import { StatementAccountSelect } from './StatementAccountSelect';

interface MoveStatementUploadsDialogProps {
  restaurantId: string;
  banks: BankLedgerLink[];
  onClose: () => void;
}

/** Older PDF imports share one bank row. The owner picks the account of each. */
export function MoveStatementUploadsDialog({ restaurantId, banks, onClose }: MoveStatementUploadsDialogProps) {
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState<Record<string, string>>({});
  const queryKey = ['shared-statement-uploads', restaurantId];

  const { data: uploads = [], isLoading, error } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error: loadError } = await supabase
        .from('bank_statement_uploads')
        .select('id, file_name, bank_name, transaction_count')
        .eq('restaurant_id', restaurantId)
        .eq('status', 'imported')
        .is('connected_bank_id', null)
        .order('created_at');
      if (loadError) throw loadError;
      return data;
    },
    staleTime: 30000,
  });

  const move = useMutation({
    mutationFn: async ({ uploadId, bankId }: { uploadId: string; bankId: string }) => {
      const { data, error: moveError } = await supabase.rpc('move_statement_upload', {
        p_upload_id: uploadId,
        p_bank_id: bankId,
        p_confirm: true,
      });
      if (moveError) throw moveError;
      return data as unknown as { line_count: number };
    },
    onSuccess: ({ line_count }) => toast.success(`${line_count} transactions moved to the account`),
    onError: (moveError: Error) => toast.error('The upload did not move', { description: moveError.message }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
      invalidateBankLedgerQueries(queryClient);
    },
  });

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
        <div key={upload.id} className="p-3 rounded-lg border border-border/40 space-y-3">
          <p className="text-[14px] font-medium text-foreground">{upload.bank_name || upload.file_name}</p>
          <p className="text-[13px] text-muted-foreground">{upload.file_name} · {upload.transaction_count ?? 0} transactions</p>
          <StatementAccountSelect
            id={`upload-${upload.id}`}
            restaurantId={restaurantId}
            banks={banks}
            value={choices[upload.id] ?? ''}
            suggestedName={upload.bank_name}
            onChange={(bankId) => setChoices((current) => ({ ...current, [upload.id]: bankId }))}
          />
          <Button
            variant="outline"
            className="h-8 px-3 rounded-lg text-[13px] font-medium"
            disabled={!choices[upload.id] || move.isPending}
            onClick={() => move.mutate({ uploadId: upload.id, bankId: choices[upload.id] })}
          >
            Move {upload.transaction_count ?? 0} transactions
          </Button>
        </div>
      ))}
    </BankDialogShell>
  );
}
