import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Check, Landmark, Loader2, Sparkles, Undo2 } from 'lucide-react';

import { useAcceptProposal, useUndoAutomation } from '@/hooks/useBankProposals';
import { useSimilarTransactions } from '@/hooks/useBankTransactions';
import { useDateFormat } from '@/hooks/useDateFormat';

import { AutoTransferPanel } from './AutoTransferPanel';

import type { BankTransaction } from '@/hooks/useBankTransactions';
import type { ChartAccount } from '@/hooks/useChartOfAccounts';

import { agreementText, canAccept, isAutoTransfer, needsLoanScreen, postedLabel, proposalTitle } from '@/lib/bankProposals';

const CONFIDENCE = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' } as const;
const HEADING = { Rule: 'Posted by a rule', AI: 'Posted from an AI suggestion' } as const;
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

interface ProposalPanelProps {
  transaction: BankTransaction;
  accounts: ChartAccount[];
  /** Show the past lines that support the suggestion. */
  showSimilar?: boolean;
  onDone?: () => void;
}

/** The suggestion for a bank line, or the undo of an automatic posting. */
export function ProposalPanel({ transaction, accounts, showSimilar = false, onDone }: ProposalPanelProps) {
  const proposal = transaction.proposals?.[0] ?? null;
  const accept = useAcceptProposal();
  const undo = useUndoAutomation();
  const { formatTransactionDate } = useDateFormat();
  const { data: similar, isLoading: similarLoading, isError: similarError } = useSimilarTransactions(proposal, showSimilar);
  if (!proposal) return null;
  if (isAutoTransfer(proposal)) return <AutoTransferPanel transaction={transaction} reason={proposal.reason} onDone={onDone} />;

  const label = postedLabel(proposal);
  const busy = accept.isPending || undo.isPending;
  const heading = label ? HEADING[label] : 'Suggestion';

  return (
    <section
      aria-label={heading}
      className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 space-y-2"
    >
      <div className="flex items-start gap-2">
        <Sparkles className="h-4 w-4 mt-0.5 shrink-0 text-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] text-muted-foreground">{heading}</p>
          <p className="text-[14px] font-medium text-foreground break-words">{proposalTitle(proposal, accounts)}</p>
          <p className="text-[13px] text-muted-foreground break-words">{proposal.reason}</p>
          {proposal.action !== 'ask' && (
            <p className="text-[13px] text-muted-foreground">
              {CONFIDENCE[proposal.confidence]}. {agreementText(proposal)}
            </p>
          )}
        </div>
      </div>

      {similarLoading && <Skeleton className="h-10 w-full" />}
      {similarError && <p role="alert" className="text-[13px] text-destructive">The similar transactions did not load.</p>}
      {showSimilar && similar && similar.length > 0 && (
        <div>
          <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider mb-1">Similar transactions</p>
          <ul className="space-y-1">
            {similar.map((past) => (
              <li key={past.id} className="flex justify-between gap-3 text-[13px] text-foreground">
                <span className="truncate">
                  {formatTransactionDate(past.transaction_date, 'MMM dd, yyyy')} · {past.description}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {money.format(past.amount)}{past.chart_account && ` · ${past.chart_account.account_name}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {needsLoanScreen(proposal) && (
        <Button asChild variant="outline" className="w-full h-9 px-4 rounded-lg text-[13px] font-medium">
          <Link to="/assets">
            <Landmark className="h-4 w-4 mr-2" aria-hidden="true" />
            Open Assets, then Loans
          </Link>
        </Button>
      )}
      {canAccept(proposal) && (
        <Button
          onClick={() => accept.mutate(proposal.id, { onSuccess: onDone })}
          disabled={busy}
          className="w-full h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          {accept.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4 mr-2" aria-hidden="true" />}
          Accept suggestion
        </Button>
      )}
      {label && (
        <Button
          variant="outline"
          onClick={() => undo.mutate(proposal.id, { onSuccess: onDone })}
          disabled={busy}
          className="w-full h-9 px-4 rounded-lg text-[13px] font-medium"
        >
          {undo.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" /> : <Undo2 className="h-4 w-4 mr-2" aria-hidden="true" />}
          Undo this posting
        </Button>
      )}
    </section>
  );
}
