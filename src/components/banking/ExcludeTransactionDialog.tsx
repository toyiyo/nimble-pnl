import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { EyeOff } from 'lucide-react';

import { useBankReviewMutations } from '@/hooks/useBankReview';

import {
  BankDialogShell,
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  GHOST_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
} from './BankDialogShell';

const REASONS = ['Duplicate', 'Personal', 'Not this restaurant'] as const;
const OTHER = 'Other';

interface ExcludeTransactionDialogProps {
  transaction: { id: string; description: string };
  /** The first choice. The duplicate list sends "Duplicate". */
  defaultReason?: (typeof REASONS)[number];
  onClose: () => void;
}

export function ExcludeTransactionDialog({ transaction, defaultReason, onClose }: ExcludeTransactionDialogProps) {
  const [choice, setChoice] = useState<string>(defaultReason ?? '');
  const [otherReason, setOtherReason] = useState('');
  const { exclude } = useBankReviewMutations();
  const reason = (choice === OTHER ? otherReason : choice).trim();

  const handleExclude = () => exclude.mutate({ transactionId: transaction.id, reason }, { onSuccess: onClose });

  return (
    <BankDialogShell
      open
      onClose={onClose}
      icon={EyeOff}
      title="Exclude this transaction"
      description={transaction.description}
      footer={
        <>
          <Button variant="ghost" className={GHOST_BUTTON_CLASS} onClick={onClose}>Cancel</Button>
          <Button className={PRIMARY_BUTTON_CLASS} disabled={!reason || exclude.isPending} onClick={handleExclude}>
            {exclude.isPending ? 'Excluding...' : 'Exclude'}
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-muted-foreground">
        An excluded transaction has no effect on your books. You can undo this at any time in the Excluded tab.
      </p>
      <div className="space-y-2">
        <Label htmlFor="exclude-reason" className={FIELD_LABEL_CLASS}>Reason</Label>
        <Select value={choice} onValueChange={setChoice}>
          <SelectTrigger id="exclude-reason" className={FIELD_CLASS}>
            <SelectValue placeholder="Choose a reason" />
          </SelectTrigger>
          <SelectContent>
            {[...REASONS, OTHER].map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {choice === OTHER && (
        <div className="space-y-2">
          <Label htmlFor="exclude-other" className={FIELD_LABEL_CLASS}>Your reason</Label>
          <Input
            id="exclude-other"
            className={FIELD_CLASS}
            value={otherReason}
            maxLength={200}
            onChange={(event) => setOtherReason(event.target.value)}
          />
        </div>
      )}
    </BankDialogShell>
  );
}
