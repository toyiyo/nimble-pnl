import { useState } from 'react';
import type { FormEvent } from 'react';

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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

import { Goal } from 'lucide-react';

import { GoalItemPicker } from '@/components/goals/GoalItemPicker';
import { useToast } from '@/hooks/use-toast';
import {
  GOAL_CONFLICT_MESSAGE,
  GoalConflictError,
  useSalesGoalItemOptions,
  useSaveSalesGoal,
} from '@/hooks/useSalesGoals';

import type { GoalFormValues, GoalPeriod, GoalTargetType, SalesGoalProgress } from '@/lib/salesGoals';

import { GOAL_NAME_MAX, goalPosLabel, validateGoalForm } from '@/lib/salesGoals';

// Create and edit form for one sales goal (design section 8.5).

const ALL_POS = 'all';
const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const INPUT_CLASS =
  'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';
const TOGGLE_ITEM_CLASS =
  'h-9 px-3 rounded-lg text-[13px] font-medium data-[state=on]:bg-foreground data-[state=on]:text-background';

interface GoalFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string | null | undefined;
  /** The goal to edit. Null for a create. */
  goal: SalesGoalProgress | null;
  /** Lets the page send focus back to the opener (design 8.5). */
  onCloseAutoFocus?: (event: Event) => void;
}

interface LoadedForm {
  key: string;
  values: GoalFormValues;
  posSystem: string | null;
  goalId: string | undefined;
  loadedUpdatedAt: string | undefined;
}

function loadForm(key: string, goal: SalesGoalProgress | null): LoadedForm {
  return {
    key,
    values: {
      name: goal?.name ?? '',
      itemNames: goal?.item_names ?? [],
      targetType: goal?.target_type ?? 'units',
      targetValue: goal ? String(goal.target_value) : '',
      period: goal?.period ?? 'week',
    },
    posSystem: goal?.pos_system ?? null,
    goalId: goal?.id,
    loadedUpdatedAt: goal?.updated_at,
  };
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="text-[13px] text-destructive">
      {message}
    </p>
  );
}

export function GoalFormDialog({ open, onOpenChange, restaurantId, goal, onCloseAutoFocus }: GoalFormDialogProps) {
  const { toast } = useToast();
  const options = useSalesGoalItemOptions(restaurantId, open);
  const saveGoal = useSaveSalesGoal(restaurantId);

  // The form loads one time each time the dialog opens, keyed by the goal id.
  // A background refetch gives a new goal object but the same key, so the draft stays.
  const formKey = open ? (goal?.id ?? 'new') : null;
  const [form, setForm] = useState<LoadedForm | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [conflict, setConflict] = useState(false);
  if (formKey !== null && form?.key !== formKey) {
    setForm(loadForm(formKey, goal));
    setSubmitted(false);
    setConflict(false);
  }
  if (formKey === null && form !== null) {
    setForm(null);
  }

  const current = form ?? loadForm(formKey ?? 'new', goal);
  const { values, posSystem } = current;
  const errors = submitted ? validateGoalForm(values) : {};
  const posSystems = options.data?.pos_systems ?? [];
  const showPos = posSystems.length > 1 || posSystem !== null;
  const posChoices = posSystem !== null && !posSystems.includes(posSystem) ? [...posSystems, posSystem] : posSystems;
  const isEdit = current.goalId !== undefined;

  // Do not close while a save runs. Its result belongs to this form, and a
  // reopened dialog must not get its toast, close, or conflict banner.
  function handleOpenChange(next: boolean) {
    if (!next && saveGoal.isPending) return;
    onOpenChange(next);
  }

  function setValues(patch: Partial<GoalFormValues>) {
    setForm((prev) => (prev ? { ...prev, values: { ...prev.values, ...patch } } : prev));
  }

  function setPosSystem(value: string) {
    setForm((prev) => (prev ? { ...prev, posSystem: value === ALL_POS ? null : value } : prev));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(validateGoalForm(values)).length > 0) return;

    setConflict(false);
    try {
      await saveGoal.mutateAsync({
        // Both are undefined for a create.
        id: current.goalId,
        loadedUpdatedAt: current.loadedUpdatedAt,
        name: values.name.trim(),
        item_names: values.itemNames,
        pos_system: posSystem,
        target_type: values.targetType as GoalTargetType,
        target_value: Number(values.targetValue.trim()),
        period: values.period as GoalPeriod,
      });
      toast({ title: isEdit ? 'Goal saved' : 'Goal created' });
      onOpenChange(false);
    } catch (error) {
      if (error instanceof GoalConflictError) {
        setConflict(true);
        return;
      }
      toast({
        title: 'Could not save the goal',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="flex flex-col max-w-lg max-h-[90vh] p-0 gap-0 border-border/40"
      >
        <DialogHeader className="shrink-0 px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <Goal className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div className="text-left">
              <DialogTitle className="text-[17px] font-semibold text-foreground">
                {isEdit ? 'Edit goal' : 'New goal'}
              </DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                Track how many of your items sell each week or month.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {conflict && (
              <div role="alert" className="p-3 rounded-lg border border-destructive/40 bg-destructive/10">
                <p className="text-[13px] text-foreground">{GOAL_CONFLICT_MESSAGE}</p>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="goal-name" className={LABEL_CLASS}>
                Name
              </Label>
              <Input
                id="goal-name"
                value={values.name}
                maxLength={GOAL_NAME_MAX}
                onChange={(event) => setValues({ name: event.target.value })}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? 'goal-name-error' : undefined}
                className={INPUT_CLASS}
              />
              <FieldError id="goal-name-error" message={errors.name} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="goal-items" className={LABEL_CLASS}>
                Items
              </Label>
              <GoalItemPicker
                id="goal-items"
                value={values.itemNames}
                onChange={(itemNames) => setValues({ itemNames })}
                rows={options.data?.items}
                isLoading={options.isLoading}
                error={options.error}
                onRetry={() => options.refetch()}
                aria-invalid={errors.items ? true : undefined}
                aria-describedby={errors.items ? 'goal-items-error' : undefined}
              />
              <FieldError id="goal-items-error" message={errors.items} />
            </div>

            {showPos && (
              <div className="space-y-2">
                <Label htmlFor="goal-pos" className={LABEL_CLASS}>
                  POS
                </Label>
                <Select value={posSystem ?? ALL_POS} onValueChange={setPosSystem}>
                  <SelectTrigger id="goal-pos" className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_POS}>{goalPosLabel(null)}</SelectItem>
                    {posChoices.map((value) => (
                      <SelectItem key={value} value={value}>
                        {goalPosLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <p className={LABEL_CLASS}>Goal type</p>
              <ToggleGroup
                type="single"
                aria-label="Goal type"
                aria-describedby={errors.targetType ? 'goal-type-error' : undefined}
                value={values.targetType}
                onValueChange={(value) => {
                  // A click on the pressed item sends ''. Keep the value.
                  if (value) setValues({ targetType: value as GoalTargetType });
                }}
                className="justify-start gap-2"
              >
                <ToggleGroupItem value="units" className={TOGGLE_ITEM_CLASS}>
                  Number of units
                </ToggleGroupItem>
                <ToggleGroupItem value="percent" className={TOGGLE_ITEM_CLASS}>
                  Percent of all units
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldError id="goal-type-error" message={errors.targetType} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="goal-target" className={LABEL_CLASS}>
                Target
              </Label>
              <Input
                id="goal-target"
                type="number"
                inputMode="decimal"
                min={values.targetType === 'percent' ? 0.1 : 1}
                max={values.targetType === 'percent' ? 100 : undefined}
                step={values.targetType === 'percent' ? 0.1 : 1}
                value={values.targetValue}
                onChange={(event) => setValues({ targetValue: event.target.value })}
                aria-invalid={errors.target ? true : undefined}
                aria-describedby={errors.target ? 'goal-target-error' : undefined}
                className={INPUT_CLASS}
              />
              <FieldError id="goal-target-error" message={errors.target} />
            </div>

            <div className="space-y-2">
              <p className={LABEL_CLASS}>Period</p>
              <ToggleGroup
                type="single"
                aria-label="Period"
                aria-describedby={errors.period ? 'goal-period-error' : undefined}
                value={values.period}
                onValueChange={(value) => {
                  if (value) setValues({ period: value as GoalPeriod });
                }}
                className="justify-start gap-2"
              >
                <ToggleGroupItem value="week" className={TOGGLE_ITEM_CLASS}>
                  Each week
                </ToggleGroupItem>
                <ToggleGroupItem value="month" className={TOGGLE_ITEM_CLASS}>
                  Each month
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldError id="goal-period-error" message={errors.period} />
            </div>
          </div>

          <DialogFooter className="shrink-0 flex-row justify-end gap-2 px-6 py-4 border-t border-border/40">
            <Button
              type="button"
              variant="ghost"
              disabled={saveGoal.isPending}
              onClick={() => handleOpenChange(false)}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saveGoal.isPending}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              {saveGoal.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
