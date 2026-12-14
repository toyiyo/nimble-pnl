import { useRef, useState } from 'react';
import type { MouseEvent } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Goal, Lock, Plus } from 'lucide-react';

import { GoalCard } from '@/components/goals/GoalCard';
import { GoalFormDialog } from '@/components/goals/GoalFormDialog';
import { GoalsIntro } from '@/components/goals/GoalsIntro';
import { PageHeader } from '@/components/PageHeader';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useToast } from '@/hooks/use-toast';
import { useArchiveSalesGoal, useSalesGoalProgress } from '@/hooks/useSalesGoals';

import type { SalesGoalProgress } from '@/lib/salesGoals';

const SKELETON_CARDS = ['a', 'b', 'c', 'd'];

/** Sends focus back to the element that opened a dialog (design 8.5, 8.7). */
function focusOpener(opener: { current: HTMLElement | null }) {
  return (event: Event) => {
    if (!opener.current?.isConnected) return;
    event.preventDefault();
    opener.current.focus();
  };
}

export default function Goals() {
  const { selectedRestaurant, loading: restaurantLoading } = useRestaurantContext();
  const { isResolved, hasCapability } = usePermissions();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const { data, isLoading, error, refetch } = useSalesGoalProgress(
    restaurantId,
    selectedRestaurant?.restaurant?.timezone,
  );

  const { toast } = useToast();
  const archiveGoal = useArchiveSalesGoal(restaurantId);

  // One form dialog and one archive dialog for the whole page.
  const [formOpen, setFormOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<SalesGoalProgress | null>(null);
  const [archivingGoal, setArchivingGoal] = useState<SalesGoalProgress | null>(null);
  const formOpener = useRef<HTMLElement | null>(null);
  const archiveOpener = useRef<HTMLElement | null>(null);

  /** Opens the form dialog. A null goal means a create. */
  function openForm(goal: SalesGoalProgress | null, trigger: HTMLElement | null) {
    formOpener.current = trigger;
    setEditingGoal(goal);
    setFormOpen(true);
  }

  function openCreate(event: MouseEvent<HTMLButtonElement>) {
    openForm(null, event.currentTarget);
  }

  function openArchive(goal: SalesGoalProgress, trigger: HTMLButtonElement | null) {
    archiveOpener.current = trigger;
    setArchivingGoal(goal);
  }

  async function confirmArchive() {
    if (!archivingGoal) return;
    try {
      await archiveGoal.mutateAsync(archivingGoal.id);
      toast({ title: 'Goal archived' });
    } catch (archiveError) {
      toast({
        title: 'Could not archive the goal',
        description: archiveError instanceof Error ? archiveError.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setArchivingGoal(null);
    }
  }

  const canView = hasCapability('view:goals');
  const canManage = hasCapability('manage:goals');
  const goals = data?.goals ?? [];
  const showNewGoal = isResolved && canManage && goals.length > 0;

  function renderBody() {
    // With no restaurant, no capability can resolve. Do not show the no-access state.
    if (!isResolved || (!selectedRestaurant && restaurantLoading)) {
      return <Skeleton data-testid="goals-permissions-skeleton" className="h-40 w-full rounded-xl" />;
    }
    if (!selectedRestaurant) {
      return <p className="text-[14px] text-muted-foreground">Select a restaurant to see goals.</p>;
    }
    if (!canView) {
      return (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <Lock className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <p className="text-[14px] font-medium text-foreground">You do not have access to goals</p>
        </div>
      );
    }
    if (isLoading) {
      return (
        <div data-testid="goals-loading" className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {SKELETON_CARDS.map((key) => (
            <Skeleton key={key} className="h-48 w-full rounded-xl" />
          ))}
        </div>
      );
    }
    // A failed background refetch keeps the good data on screen.
    if (error && !data) {
      return (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 p-4 rounded-xl border border-border/40 bg-muted/30"
        >
          <p className="text-[14px] font-medium text-foreground">Could not load goals.</p>
          <Button
            variant="outline"
            onClick={() => refetch()}
            className="h-9 px-4 rounded-lg text-[13px] font-medium"
          >
            Retry
          </Button>
        </div>
      );
    }
    if (goals.length === 0) {
      return <GoalsIntro canManage={canManage} onCreate={openCreate} />;
    }
    return (
      <div data-testid="goals-grid" className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {goals.map((goal) => (
          <GoalCard
            key={goal.id}
            goal={goal}
            canManage={canManage}
            onEdit={openForm}
            onArchive={openArchive}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-4">
      <PageHeader
        icon={Goal}
        title="Goals"
        restaurantName={selectedRestaurant?.restaurant?.name}
        actions={
          showNewGoal ? (
            <Button
              onClick={openCreate}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              New goal
            </Button>
          ) : undefined
        }
      />
      {renderBody()}

      {canManage && (
        <GoalFormDialog
          open={formOpen}
          onOpenChange={setFormOpen}
          restaurantId={restaurantId}
          goal={editingGoal}
          onCloseAutoFocus={focusOpener(formOpener)}
        />
      )}

      <AlertDialog open={archivingGoal !== null} onOpenChange={(open) => !open && setArchivingGoal(null)}>
        <AlertDialogContent onCloseAutoFocus={focusOpener(archiveOpener)}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[17px] font-semibold text-foreground">Archive goal?</AlertDialogTitle>
            <AlertDialogDescription className="text-[13px] text-muted-foreground">
              {`"${archivingGoal?.name ?? ''}" leaves the Goals page. Its sales data does not change.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-9 px-4 rounded-lg text-[13px] font-medium">Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={archiveGoal.isPending}
              onClick={(event) => {
                event.preventDefault();
                void confirmArchive();
              }}
              className="h-9 px-4 rounded-lg bg-destructive text-destructive-foreground hover:bg-destructive/90 text-[13px] font-medium"
            >
              Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
