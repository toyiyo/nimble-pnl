import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { Goal, Lock, Plus } from 'lucide-react';

import { GoalCard } from '@/components/goals/GoalCard';
import { GoalsIntro } from '@/components/goals/GoalsIntro';
import { PageHeader } from '@/components/PageHeader';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useSalesGoalProgress } from '@/hooks/useSalesGoals';

const SKELETON_CARDS = ['a', 'b', 'c', 'd'];

// The form dialog and the archive dialog come in a later task.
// Until then, these handlers do nothing.
function openCreate() {}
function openEdit() {}
function openArchive() {}

export default function Goals() {
  const { selectedRestaurant } = useRestaurantContext();
  const { isResolved, hasCapability } = usePermissions();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const { data, isLoading, error, refetch } = useSalesGoalProgress(
    restaurantId,
    selectedRestaurant?.restaurant?.timezone,
  );

  const canView = hasCapability('view:goals');
  const canManage = hasCapability('manage:goals');
  const goals = data?.goals ?? [];
  const showNewGoal = isResolved && canManage && goals.length > 0;

  function renderBody() {
    if (!isResolved) {
      return <Skeleton data-testid="goals-permissions-skeleton" className="h-40 w-full rounded-xl" />;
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
    if (error) {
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
            onEdit={openEdit}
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
    </div>
  );
}
