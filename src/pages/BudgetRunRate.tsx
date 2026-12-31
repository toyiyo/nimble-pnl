import { useState, useEffect, useMemo } from 'react';
import { startOfDay, subDays } from 'date-fns';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useOperatingCosts } from '@/hooks/useOperatingCosts';
import { useBreakEvenAnalysis } from '@/hooks/useBreakEvenAnalysis';
import { useUnifiedCOGS } from '@/hooks/useUnifiedCOGS';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { BreakEvenHeroCard } from '@/components/budget/BreakEvenHeroCard';
import { MonthlyBreakEvenProgressCard } from '@/components/budget/MonthlyBreakEvenProgressCard';
import { CostBlock } from '@/components/budget/CostBlock';
import { CostItemDialog } from '@/components/budget/CostItemDialog';
import { SalesVsBreakEvenChart } from '@/components/budget/SalesVsBreakEvenChart';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Target } from 'lucide-react';
import type { CostType, OperatingCostInput, CostBreakdownItem, ExpenseSuggestion } from '@/types/operatingCosts';
import { useExpenseSuggestions } from '@/hooks/useExpenseSuggestions';

const COST_TYPE_LABELS: Record<CostType, string> = {
  fixed: 'Add Fixed Cost',
  semi_variable: 'Add Fixed Cost',
  variable: 'Add Variable Cost',
  custom: 'Add Fixed Cost',
};

export default function BudgetRunRate() {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id || null;
  
  const {
    costs,
    isLoading: costsLoading,
    createCost,
    updateCost,
    deleteCost,
    seedDefaults,
    isSeeding,
  } = useOperatingCosts(restaurantId);
  
  const { data: breakEvenData, isLoading: analysisLoading, error: breakEvenError } = useBreakEvenAnalysis(restaurantId);

  // Unified COGS for actual vs target comparison — match break-even 14-day range
  const today = useMemo(() => startOfDay(new Date()), []);
  const historyStart = useMemo(() => subDays(today, 13), [today]);
  const { totalCOGS, isLoading: cogsLoading } = useUnifiedCOGS(restaurantId, historyStart, today);

  // Compute actual COGS % = totalCOGS / totalRevenue over the same period
  const actualCOGSPercentage = useMemo(() => {
    if (!breakEvenData?.history || breakEvenData.history.length === 0 || cogsLoading) return undefined;
    const totalRevenue = breakEvenData.history.reduce((sum, h) => sum + h.sales, 0);
    if (totalRevenue <= 0 || totalCOGS <= 0) return undefined;
    return (totalCOGS / totalRevenue) * 100;
  }, [breakEvenData, totalCOGS, cogsLoading]);

  // Target COGS % from the food_cost variable cost item
  const targetCOGSPercentage = useMemo(() => {
    const foodCostItem = breakEvenData?.variableCosts.items.find(
      (item) => item.category === 'food_cost'
    );
    return foodCostItem?.percentage;  // already in % form (e.g. 28)
  }, [breakEvenData]);

  const {
    suggestions,
    dismissSuggestion,
    snoozeSuggestion,
    acceptSuggestion,
  } = useExpenseSuggestions(restaurantId);

  // Dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<CostBreakdownItem | null>(null);
  const [dialogCostType, setDialogCostType] = useState<CostType>('custom');
  const [pendingSuggestionId, setPendingSuggestionId] = useState<string | null>(null);
  
  // Seed defaults if no costs exist
  useEffect(() => {
    if (!costsLoading && costs.length === 0 && restaurantId && !isSeeding) {
      seedDefaults();
    }
  }, [costsLoading, costs.length, restaurantId, isSeeding, seedDefaults]);
  
  const handleAddItem = (costType: CostType) => {
    setEditingItem(null);
    setDialogCostType(costType);
    setDialogOpen(true);
  };
  
  const handleEditItem = (item: CostBreakdownItem) => {
    setEditingItem(item);
    // Find the cost type from the original costs array
    const originalCost = costs.find(c => c.id === item.id);
    setDialogCostType(originalCost?.costType || 'custom');
    setDialogOpen(true);
  };
  
  const handleAcceptSuggestion = (suggestion: ExpenseSuggestion) => {
    // Pre-fill the dialog with suggestion data
    const prefilledItem: CostBreakdownItem = {
      id: 'suggestion-prefill',
      name: suggestion.suggestedName,
      category: suggestion.id.split(':').pop() || suggestion.suggestedName.toLowerCase().replace(/\s+/g, '_'),
      daily: suggestion.monthlyAmount / 100 / 30,
      monthly: suggestion.monthlyAmount / 100,
      isPercentage: false,
      source: 'manual',
    };
    setEditingItem(prefilledItem);
    setDialogCostType(suggestion.costType);
    setPendingSuggestionId(suggestion.id);
    setDialogOpen(true);
  };

  const handleSaveItem = (data: OperatingCostInput) => {
    if (editingItem && editingItem.id !== 'suggestion-prefill') {
      updateCost({
        id: editingItem.id,
        name: data.name,
        costType: data.costType,
        entryType: data.entryType,
        monthlyValue: data.monthlyValue,
        percentageValue: data.percentageValue,
        manualOverride: true,
      });
    } else {
      createCost(data);
      // Record suggestion as accepted only after user confirms save
      if (pendingSuggestionId) {
        acceptSuggestion(pendingSuggestionId);
        setPendingSuggestionId(null);
      }
    }
  };
  
  const isLoading = costsLoading || analysisLoading;

  // Shared suggestion handler props for all CostBlock instances
  const suggestionHandlers = {
    onAcceptSuggestion: handleAcceptSuggestion,
    onSnoozeSuggestion: snoozeSuggestion,
    onDismissSuggestion: dismissSuggestion,
  };

  if (!restaurantId) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Budget & Run Rate</h1>
          <p className="text-muted-foreground mt-1">
            Please select a restaurant to view your budget.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-primary/10">
              <Target className="h-6 w-6 text-primary" />
            </div>
            <div>
              <h1 className="text-3xl font-bold tracking-tight">Budget & Run Rate</h1>
              <p className="text-muted-foreground mt-1">
                Understand your daily cost to operate — and whether sales are keeping up.
              </p>
            </div>
          </div>
        </div>
      </div>
      
      <PagePurpose page="/budget" />

      {/* Hero: Daily Break-Even */}
      <BreakEvenHeroCard data={breakEvenData} isLoading={isLoading} />

      {/* Monthly progress vs break-even target */}
      <MonthlyBreakEvenProgressCard
        progress={breakEvenData?.monthlyProgress ?? null}
        isLoading={isLoading}
      />

      {/* Cost Structure Section */}
      <Card>
        <CardHeader>
          <CardTitle>What makes up your daily cost</CardTitle>
          <CardDescription>
            Configure your fixed and variable operating costs to calculate your break-even point
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : (
            <>
              {/* Fixed Costs (all dollar-amount items) */}
              <CostBlock
                title="Fixed Costs"
                subtitle="Dollar amounts that don't scale with sales"
                totalDaily={breakEvenData?.fixedCosts.totalDaily || 0}
                items={breakEvenData?.fixedCosts.items || []}
                onAddItem={() => handleAddItem('fixed')}
                onEditItem={handleEditItem}
                onDeleteItem={deleteCost}
                showAddButton
                suggestions={suggestions.filter(s => s.costType !== 'variable')}
                {...suggestionHandlers}
              />

              {/* Variable Costs (all percentage items) */}
              <CostBlock
                title="Variable Costs"
                subtitle="Percentages that scale with sales"
                totalDaily={breakEvenData?.variableCosts.totalDaily || 0}
                items={breakEvenData?.variableCosts.items || []}
                onAddItem={() => handleAddItem('variable')}
                onEditItem={handleEditItem}
                onDeleteItem={deleteCost}
                showAddButton
                showPercentages
                suggestions={suggestions.filter(s => s.costType === 'variable')}
                {...suggestionHandlers}
              />
            </>
          )}
        </CardContent>
      </Card>
      
      {/* Sales vs Cost Reality Chart */}
      <SalesVsBreakEvenChart
        data={breakEvenData}
        isLoading={isLoading}
        error={breakEvenError}
        actualCOGSPercentage={actualCOGSPercentage}
        targetCOGSPercentage={targetCOGSPercentage}
      />
      
      {/* Cost Item Dialog */}
      <CostItemDialog
        key={editingItem?.id ?? 'new'}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSave={handleSaveItem}
        editingItem={editingItem}
        costType={dialogCostType}
        title={COST_TYPE_LABELS[dialogCostType]}
      />
    </div>
  );
}
