import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

import { Settings2 } from 'lucide-react';

import { useAcceptRuleProposal, useDismissRuleProposal, useRuleProposals } from '@/hooks/useBankProposals';
import type { RuleProposal } from '@/types/bankProposals';

function RuleProposalRow({ proposal }: { proposal: RuleProposal }) {
  const [autoApply, setAutoApply] = useState(false);
  const accept = useAcceptRuleProposal();
  const dismiss = useDismissRuleProposal();
  const busy = accept.isPending || dismiss.isPending;
  const bank = proposal.connected_bank;
  const switchId = `rule-proposal-auto-${proposal.id}`;

  return (
    <li className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-border/40 bg-background">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-foreground break-words">
          <span className="capitalize">{proposal.vendor_key}</span> → {proposal.account?.account_name}
        </p>
        <p className="text-[13px] text-muted-foreground">
          {proposal.direction === 'debit' ? 'Money out' : 'Money in'}
          {bank && `, only on ${[bank.institution_name, bank.account_mask].filter(Boolean).join(' ')}`}.
          {' '}You made this change two times.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <Switch id={switchId} checked={autoApply} onCheckedChange={setAutoApply} aria-label={`Post automatically: ${proposal.vendor_key}`} className="data-[state=checked]:bg-foreground" />
          <Label htmlFor={switchId} className="text-[13px] text-muted-foreground">Post automatically</Label>
        </div>
        <Button
          aria-label={`Create rule: ${proposal.vendor_key}`}
          onClick={() => accept.mutate({ id: proposal.id, autoApply })}
          disabled={busy}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
        >
          Create rule
        </Button>
        <Button
          variant="ghost"
          aria-label={`Dismiss: ${proposal.vendor_key}`}
          onClick={() => dismiss.mutate(proposal.id)}
          disabled={busy}
          className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          Dismiss
        </Button>
      </div>
    </li>
  );
}

/** Rules that the app proposes. It shows nothing when there is no proposal. */
export function RuleProposalsCard({ restaurantId }: { restaurantId: string | undefined }) {
  const { data: proposals, error } = useRuleProposals(restaurantId);
  if (error) {
    return <p role="alert" className="text-[13px] text-destructive mb-4">The suggested rules did not load. Refresh the page.</p>;
  }
  if (!proposals?.length) return null;
  return (
    <section aria-labelledby="rule-proposals-title" className="mb-4 rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50 flex items-center gap-2">
        <Settings2 className="h-4 w-4 text-foreground" aria-hidden="true" />
        <h3 id="rule-proposals-title" className="text-[13px] font-semibold text-foreground">Suggested rules</h3>
        <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">{proposals.length}</span>
      </div>
      <ul className="p-4 space-y-2">
        {proposals.map((proposal) => <RuleProposalRow key={proposal.id} proposal={proposal} />)}
      </ul>
    </section>
  );
}
