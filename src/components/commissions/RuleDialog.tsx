import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { AlertTriangle, BadgeDollarSign } from 'lucide-react';

import { useToast } from '@/hooks/use-toast';
import { useSaveCommissionRules, type CommissionRule } from '@/hooks/useCommissions';

import { formatDateOnly } from '@/lib/dateOnly';
import {
  buildRuleDialogSave,
  isBackdated,
  laterVersionDate,
  ruleDialogDefaults,
  type RuleDialogErrors,
  type RuleDialogForm,
  type RuleDialogTarget,
} from '@/lib/commissions/itemRules';
import { RATE_TYPE_LABELS, type EditableRateType } from '@/lib/commissions/ruleValidation';
import { CommissionSaveConflictError } from '@/lib/commissions/versionGuard';

import { ItemCombobox } from './ItemCombobox';

interface RuleDialogProps {
  restaurantId: string | undefined;
  target: RuleDialogTarget;
  /** The restaurant business date of today. */
  today: string;
  /** The first business date of the item search (D5 `p_since`). */
  since: string;
  canEdit: boolean;
  /** The keys of items with a current rule. "Add item" hides and blocks them. */
  ruleKeys: ReadonlySet<string>;
  /** All rule versions that the page shows. The save guard compares with them. */
  rules: readonly CommissionRule[];
  onClose: () => void;
}

const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const FIELD_CLASS = 'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg';
const WARNING_PANEL_CLASS = 'flex items-center gap-2 p-2.5 rounded-lg bg-warning/10 border border-warning/20';

const TITLES: Record<RuleDialogTarget['mode'], string> = {
  add: 'Add item',
  change: 'Change rate',
  stop: 'Stop paying',
};

const SAVE_LABELS: Record<RuleDialogTarget['mode'], string> = {
  add: 'Add item',
  change: 'Save rate',
  stop: 'Stop paying',
};

const TOASTS: Record<RuleDialogTarget['mode'], string> = {
  add: 'Item added',
  change: 'Rate saved',
  stop: 'Commission stopped',
};

function FieldError({ id, text }: Readonly<{ id: string; text: string | undefined }>) {
  if (!text) return null;
  return (
    <p id={id} className="text-[13px] text-destructive">
      {text}
    </p>
  );
}

/**
 * The single rule dialog of the Items tab (D9): "Add item", "Change rate"
 * and "Stop paying". Each save adds one rule version from the chosen date.
 */
export function RuleDialog({
  restaurantId,
  target,
  today,
  since,
  canEdit,
  ruleKeys,
  rules,
  onClose,
}: Readonly<RuleDialogProps>) {
  const [form, setForm] = useState<RuleDialogForm>(() => ruleDialogDefaults(target, today));
  // The versions as the dialog opened. The save guard compares with them, so
  // a refetch while the dialog is open does not hide a change by another manager.
  const [known] = useState(() => rules);
  const [errors, setErrors] = useState<RuleDialogErrors>({});
  const save = useSaveCommissionRules(restaurantId);
  const { toast } = useToast();

  const mode = target.mode;
  const isStop = mode === 'stop';
  const dateLabel = isStop ? 'Stops on' : 'Starts on';
  const backdated = isBackdated(form.date, today);
  const laterDate = mode === 'add' ? null : laterVersionDate(form.date, target.row.latestEffectiveFrom);
  const itemName = mode === 'add' ? form.itemName : target.row.itemName;
  const descriptions: Record<RuleDialogTarget['mode'], string> = {
    add: 'Pick a sold item and its commission.',
    change: `A new rate for ${itemName} from this date.`,
    stop: `No commission for ${itemName} from this date.`,
  };
  const description = descriptions[mode];
  const dateDescribedBy = [
    errors.date && 'rule-dialog-date-error',
    backdated && 'rule-dialog-backdate',
    laterDate && 'rule-dialog-later-version',
  ]
    .filter(Boolean)
    .join(' ');

  const update = (patch: Partial<RuleDialogForm>) => setForm((prev) => ({ ...prev, ...patch }));

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Only "Add item" blocks an item that has a current rule.
    const result = buildRuleDialogSave(form, mode === 'add' ? { blockedKeys: ruleKeys } : {});
    if ('errors' in result) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    save.mutate({ rules: [result.rule], known }, {
      onSuccess: () => {
        toast({ title: TOASTS[mode] });
        onClose();
      },
      onError: (error) => {
        toast({
          title: 'The change was not saved',
          description: error instanceof Error ? error.message : 'Try again.',
          variant: 'destructive',
        });
        // After a conflict, the page shows the latest versions. The manager
        // checks them and opens the dialog again.
        if (error instanceof CommissionSaveConflictError) onClose();
      },
    });
  };

  const rateType = form.rateType === 'off' ? 'flat' : form.rateType;

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-md max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <BadgeDollarSign className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">{TITLES[mode]}</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">{description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate>
          <div className="px-6 py-5 space-y-5">
            {mode === 'add' && (
              <div className="space-y-1.5">
                <Label htmlFor="rule-dialog-item" className={LABEL_CLASS}>
                  Item
                </Label>
                {form.itemName !== '' && (
                  <p className="text-[14px] font-medium text-foreground" data-testid="rule-dialog-picked-item">
                    {form.itemName}
                  </p>
                )}
                <ItemCombobox
                  id="rule-dialog-item"
                  restaurantId={restaurantId}
                  since={since}
                  canEdit={canEdit}
                  pickedKeys={ruleKeys}
                  onPick={(candidate) => update({ itemName: candidate.item_name })}
                />
                <FieldError id="rule-dialog-item-error" text={errors.item} />
              </div>
            )}

            {!isStop && (
              <div className="flex flex-wrap items-start gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="rule-dialog-type" className={LABEL_CLASS}>
                    Type
                  </Label>
                  <Select value={rateType} onValueChange={(value) => update({ rateType: value as EditableRateType })}>
                    <SelectTrigger id="rule-dialog-type" className={`${FIELD_CLASS} w-[150px]`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="flat">{RATE_TYPE_LABELS.flat}</SelectItem>
                      <SelectItem value="percent">{RATE_TYPE_LABELS.percent}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rule-dialog-rate" className={LABEL_CLASS}>
                    {rateType === 'flat' ? 'Amount ($)' : 'Amount (%)'}
                  </Label>
                  <Input
                    id="rule-dialog-rate"
                    inputMode="decimal"
                    value={form.rate}
                    onChange={(e) => update({ rate: e.target.value })}
                    aria-label={itemName ? `Rate for ${itemName}` : undefined}
                    aria-invalid={errors.rate ? true : undefined}
                    aria-describedby={errors.rate ? 'rule-dialog-rate-error' : undefined}
                    className={`${FIELD_CLASS} w-[120px] tabular-nums focus-visible:ring-1 focus-visible:ring-border`}
                  />
                  <FieldError id="rule-dialog-rate-error" text={errors.rate} />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="rule-dialog-date" className={LABEL_CLASS}>
                {dateLabel}
              </Label>
              <Input
                id="rule-dialog-date"
                type="date"
                value={form.date}
                onChange={(e) => update({ date: e.target.value })}
                aria-invalid={errors.date ? true : undefined}
                aria-describedby={dateDescribedBy || undefined}
                className={`${FIELD_CLASS} w-[180px] focus-visible:ring-1 focus-visible:ring-border`}
              />
              <FieldError id="rule-dialog-date-error" text={errors.date} />
              {backdated && (
                <div id="rule-dialog-backdate" className={WARNING_PANEL_CLASS}>
                  <AlertTriangle className="h-4 w-4 shrink-0 text-warning-strong" aria-hidden="true" />
                  <p className="text-[13px] text-foreground">This changes commission for sales already made.</p>
                </div>
              )}
              {laterDate && (
                <div id="rule-dialog-later-version" className={WARNING_PANEL_CLASS}>
                  <AlertTriangle className="h-4 w-4 shrink-0 text-warning-strong" aria-hidden="true" />
                  <p className="text-[13px] text-foreground">
                    A later change on {formatDateOnly(laterDate, 'MMM d, yyyy')} still applies.
                  </p>
                </div>
              )}
            </div>
          </div>
          <DialogFooter className="px-6 pb-6 gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              disabled={save.isPending}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={save.isPending || !canEdit}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              {save.isPending ? 'Saving…' : SAVE_LABELS[mode]}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
