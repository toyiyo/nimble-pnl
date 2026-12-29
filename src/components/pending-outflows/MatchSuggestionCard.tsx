import { format } from "date-fns";

import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

import { CheckCircle2, Building2, Calendar, TrendingDown } from "lucide-react";

import { usePendingOutflowMutations } from "@/hooks/usePendingOutflows";

import type { PendingOutflowMatch, PendingOutflow } from "@/types/pending-outflows";

import { parseLocalDate } from "@/lib/parseLocalDate";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/pdfExport";

import { CategoryChangeNotice } from "./CategoryChangeNotice";

const HIGH_CONFIDENCE_SCORE = 85;

interface MatchSuggestionCardProps {
  match: PendingOutflowMatch;
  pendingOutflow: PendingOutflow;
}

export function MatchSuggestionCard({ match, pendingOutflow }: MatchSuggestionCardProps) {
  const { confirmMatch } = usePendingOutflowMutations();

  const lineAmount = formatCurrency(Math.abs(match.line_amount));
  const days = Math.abs(match.date_delta);

  const handleConfirm = () => {
    confirmMatch.mutate({
      pendingOutflowId: pendingOutflow.id,
      bankTransactionId: match.bank_transaction_id,
    });
  };

  return (
    <Card className="border-border/40 rounded-xl">
      <CardContent className="p-3 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0 space-y-2">
            <span
              className={cn(
                "inline-block text-[11px] px-1.5 py-0.5 rounded-md",
                match.match_score >= HIGH_CONFIDENCE_SCORE ? "bg-foreground text-background" : "bg-muted text-foreground",
              )}
            >
              {match.match_score}% Match
            </span>

            <div className="grid grid-cols-2 gap-2 text-[13px]">
              <div className="flex items-center gap-1 text-muted-foreground min-w-0">
                <Building2 className="w-3 h-3 shrink-0" />
                <span className="truncate" title={match.payee_similarity}>
                  {match.payee_similarity}
                </span>
              </div>

              <div className="flex items-center gap-1 text-muted-foreground">
                <Calendar className="w-3 h-3 shrink-0" />
                <span>{format(parseLocalDate(match.line_date), 'MMM d, yyyy')}</span>
              </div>

              <div className="flex items-center gap-1">
                <TrendingDown className="w-3 h-3 shrink-0 text-destructive" />
                <span className="font-semibold">{lineAmount}</span>
              </div>

              {Math.abs(match.amount_delta) > 0.01 && (
                <div className="text-muted-foreground">
                  Δ {formatCurrency(Math.abs(match.amount_delta))}
                </div>
              )}

              {days !== 0 && (
                <div className="text-muted-foreground col-span-2">
                  {days} day{days !== 1 ? 's' : ''} {match.date_delta > 0 ? 'after' : 'before'} issue date
                </div>
              )}
            </div>

            {match.line_description && (
              <p className="text-[13px] text-muted-foreground line-clamp-1">{match.line_description}</p>
            )}
          </div>

          <Button
            onClick={(e) => {
              // The expense card opens the edit dialog on a click.
              e.stopPropagation();
              handleConfirm();
            }}
            onKeyDown={(e) => e.stopPropagation()}
            disabled={confirmMatch.isPending}
            aria-label={`Confirm the match with ${match.payee_similarity}, ${lineAmount}`}
            className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium shrink-0"
          >
            <CheckCircle2 className="w-3 h-3 mr-1" />
            Confirm
          </Button>
        </div>
        <CategoryChangeNotice
          lineCategoryId={match.category_id}
          lineCategoryName={match.category_name}
          expenseCategoryId={pendingOutflow.category_id}
          expenseCategoryName={pendingOutflow.chart_account?.account_name}
        />
      </CardContent>
    </Card>
  );
}
