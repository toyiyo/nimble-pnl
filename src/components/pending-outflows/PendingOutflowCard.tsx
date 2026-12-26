import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePendingOutflowMutations } from "@/hooks/usePendingOutflows";
import { usePendingOutflowMatches } from "@/hooks/usePendingOutflows";
import { usePermissions } from "@/hooks/usePermissions";
import { MatchSuggestionCard } from "./MatchSuggestionCard";
import { ManualMatchDialog } from "./ManualMatchDialog";
import type { PendingOutflow } from "@/types/pending-outflows";
import { formatCurrency } from "@/utils/pdfExport";
import { format } from "date-fns";
import { CheckCircle2, XCircle, FileText, Calendar, Hash, Trash2, Sparkles, Link, Printer } from "lucide-react";
import { isExpenseDateFarFromUpload } from "@/lib/expenseUploadDate";
import { safeTz } from "@/lib/restaurantClock";
import { cn } from "@/lib/utils";
import { useRestaurantContext } from "@/contexts/RestaurantContext";

interface PendingOutflowCardProps {
  outflow: PendingOutflow;
  onEdit?: (outflow: PendingOutflow) => void;
  onPrintCheck?: (outflow: PendingOutflow) => void;
}

export const PendingOutflowCard = ({ outflow, onEdit, onPrintCheck }: PendingOutflowCardProps) => {
  const [showVoidDialog, setShowVoidDialog] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [showMatches, setShowMatches] = useState(false);
  const [showManualMatch, setShowManualMatch] = useState(false);
  
  const { selectedRestaurant } = useRestaurantContext();
  const { voidPendingOutflow, deletePendingOutflow, unlinkMatch } = usePendingOutflowMutations();
  const { data: matches } = usePendingOutflowMatches(outflow.id);
  const { hasCapability, isResolved } = usePermissions();

  const statusConfig = {
    pending: { 
      label: 'Pending', 
      className: 'bg-gradient-to-r from-yellow-500 to-orange-600',
      icon: Calendar
    },
    stale_30: { 
      label: 'Stale (30+ days)', 
      className: 'bg-gradient-to-r from-orange-500 to-red-600',
      icon: Calendar
    },
    stale_60: { 
      label: 'Stale (60+ days)', 
      className: 'bg-gradient-to-r from-red-500 to-red-700',
      icon: Calendar
    },
    stale_90: { 
      label: 'Stale (90+ days)', 
      className: 'bg-gradient-to-r from-red-600 to-red-900',
      icon: Calendar
    },
    cleared: { 
      label: 'Cleared', 
      className: 'bg-gradient-to-r from-green-500 to-emerald-600',
      icon: CheckCircle2
    },
    voided: { 
      label: 'Voided', 
      className: 'bg-gradient-to-r from-gray-500 to-gray-600',
      icon: XCircle
    },
  };

  const config = statusConfig[outflow.status];
  const Icon = config.icon;
  
  const paymentMethodLabels = {
    check: 'Check',
    ach: 'ACH',
    other: 'Other',
  };

  const handleVoid = () => {
    voidPendingOutflow.mutate(
      { id: outflow.id, reason: voidReason },
      { onSuccess: () => setShowVoidDialog(false) }
    );
  };

  const handleDelete = () => {
    if (confirm('Are you sure you want to delete this expense? This action cannot be undone.')) {
      deletePendingOutflow.mutate(outflow.id);
    }
  };

  // The match suggestions use the date. A wrong year hides the match.
  const hasDateFarFromUpload =
    (outflow.status === 'pending' || outflow.status.startsWith('stale_')) &&
    isExpenseDateFarFromUpload(outflow.issue_date, outflow.created_at, safeTz(selectedRestaurant?.restaurant?.timezone));

  const hasHighScoreMatch = matches && matches.length > 0 && matches[0].match_score >= 85;

  return (
    <>
      <Card 
        className={cn(
          "transition-all hover:shadow-lg hover:border-primary/30 cursor-pointer group",
          outflow.status === 'cleared' && "opacity-60",
          hasHighScoreMatch && "border-green-500/50 bg-green-50/5"
        )}
        onClick={() => onEdit?.(outflow)}
        role="button"
        tabIndex={0}
        aria-label={`Edit expense for ${outflow.vendor_name}`}
        onKeyDown={(e) => {
          // A key on a button in the card must not open the edit dialog.
          if (e.key === 'Enter' && e.target === e.currentTarget) onEdit?.(outflow);
        }}
      >
        <CardContent className="p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-2">
                <h3 className="font-semibold text-lg truncate">{outflow.vendor_name}</h3>
                <Badge className={config.className}>
                  <Icon className="w-3 h-3 mr-1" />
                  {config.label}
                </Badge>
                {hasHighScoreMatch && (
                  <Badge className="bg-gradient-to-r from-green-500 to-emerald-600">
                    <Sparkles className="w-3 h-3 mr-1" />
                    Match Found
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm text-muted-foreground">
                <div className="flex items-center gap-1">
                  <FileText className="w-3 h-3" />
                  <span>{paymentMethodLabels[outflow.payment_method]}</span>
                </div>
                
                <div className="flex items-center gap-1">
                  <Calendar className="w-3 h-3" />
                  <span>{format(new Date(outflow.issue_date), 'MMM d, yyyy')}</span>
                </div>

                {outflow.reference_number && (
                  <div className="flex items-center gap-1">
                    <Hash className="w-3 h-3" />
                    <span>{outflow.reference_number}</span>
                  </div>
                )}

                {outflow.chart_account && (
                  <div className="truncate" title={outflow.chart_account.account_name}>
                    {outflow.chart_account.account_name}
                  </div>
                )}
              </div>

              {hasDateFarFromUpload && (
                <p className="text-[13px] text-destructive mt-2">
                  Check the date. It is more than one year from the day that you added this expense.
                </p>
              )}

              {outflow.notes && (
                <p className="text-sm text-muted-foreground mt-2 line-clamp-2">
                  {outflow.notes}
                </p>
              )}

              {outflow.voided_reason && (
                <p className="text-sm text-destructive mt-2">
                  Void reason: {outflow.voided_reason}
                </p>
              )}
            </div>

            <div className="flex flex-col items-end gap-2">
              <span className="text-xl font-bold text-destructive">
                {formatCurrency(outflow.amount)}
              </span>

              {outflow.status === 'pending' || outflow.status.startsWith('stale_') ? (
                <div className="flex gap-1">
                  {onPrintCheck && isResolved && hasCapability('edit:pending_outflows') && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPrintCheck(outflow);
                      }}
                      className="h-8 px-2 rounded-lg text-[13px] font-medium"
                      aria-label={`Print check for ${outflow.vendor_name}`}
                    >
                      <Printer className="h-3.5 w-3.5 mr-1" />
                      Print
                    </Button>
                  )}
                  {matches && matches.length > 0 && (
                    <Button
                      size="sm"
                      variant={hasHighScoreMatch ? "default" : "outline"}
                      onClick={(e) => { e.stopPropagation(); setShowMatches(!showMatches); }}
                    >
                      <Sparkles className="w-3 h-3 mr-1" />
                      {hasHighScoreMatch ? 'Confirm Match' : `${matches.length} Match${matches.length > 1 ? 'es' : ''}`}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={(e) => { e.stopPropagation(); setShowManualMatch(true); }}
                    aria-label="Manual match transaction"
                  >
                    <Link className="w-3 h-3" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => { e.stopPropagation(); setShowVoidDialog(true); }}
                    aria-label="Void expense"
                  >
                    <XCircle className="w-3 h-3" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => { e.stopPropagation(); handleDelete(); }}
                    aria-label="Delete expense"
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              ) : outflow.status === 'cleared' && outflow.cleared_at ? (
                <div className="flex flex-col items-end gap-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      Cleared {format(new Date(outflow.cleared_at), 'MMM d')}
                    </span>
                    {outflow.auto_linked_at && (
                      <Badge
                        variant="outline"
                        className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground"
                      >
                        Auto-matched
                      </Badge>
                    )}
                    {!outflow.category_id && (
                      <Badge
                        variant="outline"
                        className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground"
                      >
                        Needs category
                      </Badge>
                    )}
                  </div>
                  {/* Gate on the link, not on auto_linked_at: the unlink RPC
                      accepts manual matches too, and it rejects a cleared
                      outflow with no linked transaction. */}
                  {outflow.linked_bank_transaction_id && isResolved && hasCapability('edit:pending_outflows') && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        unlinkMatch.mutate(outflow.id);
                      }}
                      onKeyDown={(e) => {
                        // The card is a role="button" with an Enter handler.
                        // Stop the keydown here, or Enter on this button also
                        // opens the edit dialog.
                        e.stopPropagation();
                      }}
                      disabled={unlinkMatch.isPending && unlinkMatch.variables === outflow.id}
                      className="h-8 px-2 rounded-lg text-[13px] font-medium"
                      aria-label={`Undo match for ${outflow.vendor_name}`}
                    >
                      Undo match
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          {showMatches && matches && matches.length > 0 && (
            <div className="mt-4 pt-4 border-t space-y-2">
              <h4 className="text-sm font-semibold">Suggested Matches</h4>
              {matches.slice(0, 3).map((match) => (
                <MatchSuggestionCard
                  key={match.bank_transaction_id}
                  match={match}
                  pendingOutflow={outflow}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={showVoidDialog} onOpenChange={setShowVoidDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Void Expense</AlertDialogTitle>
            <AlertDialogDescription>
              Mark this expense as voided (e.g., check was cancelled or lost).
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-2">
            <Label htmlFor="void_reason">Reason for voiding</Label>
            <Input
              id="void_reason"
              placeholder="e.g., Check cancelled, reissued under new number"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
            />
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setVoidReason('')}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleVoid}
              disabled={!voidReason.trim()}
            >
              Void Expense
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Manual Match Dialog */}
      {selectedRestaurant && showManualMatch && (
        <ManualMatchDialog
          isOpen
          onClose={() => setShowManualMatch(false)}
          pendingOutflow={outflow}
          restaurantId={selectedRestaurant.restaurant_id}
        />
      )}
    </>
  );
};
