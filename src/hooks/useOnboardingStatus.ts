
import { useQuery } from '@tanstack/react-query';
import { supabase } from "@/integrations/supabase/client";
import type { Database } from '@/integrations/supabase/types';
import type { PostgrestResponse } from '@supabase/supabase-js';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useAccountingSetup } from '@/hooks/useAccountingGuide';
import { usePermissions } from '@/hooks/usePermissions';
import { hasStartedBooks } from '@/lib/accounting/setupSteps';
import { SUBSCRIPTION_FEATURES, SubscriptionTier } from '@/lib/subscriptionPlans';

export interface OnboardingStep {
  id: string;
  label: string;
  description: string;
  path: string;
  isCompleted: boolean;
  category: 'operations' | 'inventory' | 'finance';
  ctaText?: string;
  /** Feature key for subscription-gated features */
  featureKey?: keyof typeof SUBSCRIPTION_FEATURES;
  /** Required tier for this feature (computed from featureKey) */
  requiredTier?: SubscriptionTier;
}

export interface OnboardingStatus {
  steps: OnboardingStep[];
  completedCount: number;
  totalCount: number;
  percentage: number;
  isLoading: boolean;
  error: unknown | null;
  refetch: () => Promise<unknown>;
}

const onboardingTables = {
  collaborators: 'user_restaurants',
  employees: 'employees',
  recipes: 'recipes',
  receiptImports: 'receipt_imports',
  inventoryReconciliations: 'inventory_reconciliations',
  inventoryTransactions: 'inventory_transactions',
  connectedBanks: 'connected_banks',
  bankTransactions: 'bank_transactions',
  squareConnections: 'square_connections',
  toastConnections: 'toast_connections',
  cloverConnections: 'clover_connections',
  shift4Connections: 'shift4_connections',
  invitations: 'invitations',
  products: 'products'
} as const satisfies Record<string, keyof Database['public']['Tables']>;

// Only the tables this hook reads. The union of every table name makes
// `supabase.from(table)` hit TS2589 (type instantiation is excessively deep).
type TableName = (typeof onboardingTables)[keyof typeof onboardingTables];

// The part of the query builder that countRowsUpToLimit uses. The full builder
// type over the TableName union is too deep for tsc (TS2589).
interface RowQuery {
  eq(column: string, value: string): RowQuery;
  limit(count: number): PromiseLike<PostgrestResponse<{ id: string }>>;
}

interface RowCheckOptions {
  /** The number of rows that the step needs. */
  limit?: number;
  filters?: Record<string, string>;
  /** False when the role cannot read the table. */
  canRead?: boolean;
}

/**
 * Count the rows of a restaurant, up to `limit`.
 *
 * Do not ask PostgREST for `count: 'exact'` here. The access policy runs for each
 * row, so an exact count of a large table goes past the statement limit.
 *
 * Set `canRead` for a large table. The policy hides each row from a role without
 * the right. `LIMIT` then finds no row, and the database reads the full table.
 */
const countRowsUpToLimit = async (
  restaurantId: string,
  table: TableName,
  { limit = 1, filters = {}, canRead = true }: RowCheckOptions = {}
): Promise<{ count: number; error: Error | null }> => {
  if (!canRead) return { count: 0, error: null };

  let query = supabase.from(table).select('id') as unknown as RowQuery;
  query = query.eq('restaurant_id', restaurantId);
  for (const [column, value] of Object.entries(filters)) {
    query = query.eq(column, value);
  }

  const { data, error } = await query.limit(limit);
  return { count: data?.length ?? 0, error: error as Error | null };
};

/**
 * Extract restaurant ID from the context object.
 * The context shape varies, so we check multiple possible paths.
 */
function getRestaurantId(selectedRestaurant: ReturnType<typeof useRestaurantContext>['selectedRestaurant']): string | null {
  if (!selectedRestaurant) return null;
  // Primary path: restaurant_id from user_restaurants join
  if (selectedRestaurant.restaurant_id) return selectedRestaurant.restaurant_id;
  // Fallback: nested restaurant object
  if (selectedRestaurant.restaurant?.id) return selectedRestaurant.restaurant.id;
  // Last resort: direct id (shouldn't happen in practice)
  if ('id' in selectedRestaurant && typeof selectedRestaurant.id === 'string') {
    return selectedRestaurant.id;
  }
  return null;
}

export function useOnboardingStatus(): OnboardingStatus {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = getRestaurantId(selectedRestaurant);
  const isDev = import.meta.env.DEV;

  // The same rights as the SELECT policies of the tables below.
  const { hasCapability } = usePermissions();
  const canViewInventory = hasCapability('view:inventory');
  const canViewTransactions = hasCapability('view:transactions');

  const accounting = useAccountingSetup();

  const { data: status, isLoading: isStatusLoading, error, refetch } = useQuery({
    queryKey: ['onboarding-status', restaurantId, canViewInventory, canViewTransactions],
    queryFn: async () => {
      if (!restaurantId) {
        if (isDev) {
          console.warn('useOnboardingStatus: Missing restaurant ID', { selectedRestaurant });
        }
        return null;
      }

      try {
        // Run all checks in parallel
        const [
          collaboratorResult,
          employeeResult,
          recipeResult,
          receiptResult,
          inventoryResult,
          inventoryTransactionsResult,
          bankResult,
          bankTransactionsResult,
          squareResult,
          toastResult,
          cloverResult,
          shift4Result,
          invitationResult,
          productResult
        ] = await Promise.all([
          // 1. Collaborators. Two rows, because the step needs more than the owner.
          countRowsUpToLimit(restaurantId, onboardingTables.collaborators, { limit: 2 }),

          // 2. Employees
          countRowsUpToLimit(restaurantId, onboardingTables.employees),

          // 3. Recipes
          countRowsUpToLimit(restaurantId, onboardingTables.recipes),

          // 4. Receipt Imports (uploaded receipts)
          countRowsUpToLimit(restaurantId, onboardingTables.receiptImports),

          // 5. Inventory Reconciliations
          countRowsUpToLimit(restaurantId, onboardingTables.inventoryReconciliations),
          
          // 5b. Alternative: Inventory Transactions
          countRowsUpToLimit(restaurantId, onboardingTables.inventoryTransactions, {
            canRead: canViewInventory,
          }),
          
          // 6. Bank Account (connected banks via Stripe)
          countRowsUpToLimit(restaurantId, onboardingTables.connectedBanks),
          
          // 6b. Alternative: Bank Transactions (if statements were uploaded)
          countRowsUpToLimit(restaurantId, onboardingTables.bankTransactions, {
            canRead: canViewTransactions,
          }),
            
          // 7. Specific POS Connections
          countRowsUpToLimit(restaurantId, onboardingTables.squareConnections),
          countRowsUpToLimit(restaurantId, onboardingTables.toastConnections),
          countRowsUpToLimit(restaurantId, onboardingTables.cloverConnections),
          countRowsUpToLimit(restaurantId, onboardingTables.shift4Connections),

          // 8. Invitations (Pending Collaborators)
          countRowsUpToLimit(restaurantId, onboardingTables.invitations, {
            filters: { status: 'pending' },
          }),

          // 9. Products (Inventory Items)
          countRowsUpToLimit(restaurantId, onboardingTables.products, {
            canRead: canViewInventory,
          })
        ]);

        // Check for errors
        const results = [
          { name: 'collaborators', ...collaboratorResult },
          { name: 'employees', ...employeeResult },
          { name: 'recipes', ...recipeResult },
          { name: 'receipt_imports', ...receiptResult },
          { name: 'inventory_reconciliations', ...inventoryResult },
          { name: 'inventory_transactions', ...inventoryTransactionsResult },
          { name: 'connected_banks', ...bankResult },
          { name: 'bank_transactions', ...bankTransactionsResult },
          { name: 'square', ...squareResult },
          { name: 'toast', ...toastResult },
          { name: 'clover', ...cloverResult },
          { name: 'shift4', ...shift4Result },
          { name: 'invitations', ...invitationResult },
          { name: 'products', ...productResult }
        ];

        const errors = results.filter(r => r?.error);
        if (errors.length > 0) {
          // Errors are treated as 0 counts to prevent blocking the UI
          if (isDev) {
            console.warn('useOnboardingStatus: Some checks failed (defaulting to 0)', errors.map(e => ({
              name: e.name,
              error: e.error?.message || e.error
            })));
          }
          // We DO NOT throw here anymore.
        }

        // Helper to safely get count
        const getCount = (res: Awaited<ReturnType<typeof countRowsUpToLimit>>) => {
          if (res?.error) return 0;
          // Handle both null and undefined, default to 0
          return res?.count ?? 0;
        };

        const squareCount = getCount(squareResult);
        const toastCount = getCount(toastResult);
        const cloverCount = getCount(cloverResult);
        const shift4Count = getCount(shift4Result);

        const hasDirectPos = squareCount > 0 || 
                            toastCount > 0 || 
                            cloverCount > 0 || 
                            shift4Count > 0;

        // Helper functions for data detection with fallbacks
        const hasInventoryData = () =>
          getCount(inventoryResult) > 0 || 
          getCount(inventoryTransactionsResult) > 0 || 
          getCount(productResult) > 0;
        
        const hasBankData = () =>
          getCount(bankResult) > 0 || getCount(bankTransactionsResult) > 0;

        const finalStatus = {
          hasPos: hasDirectPos,
          hasCollaborators: (getCount(collaboratorResult) > 1) || (getCount(invitationResult) > 0),
          hasEmployees: getCount(employeeResult) > 0,
          hasRecipes: getCount(recipeResult) > 0,
          hasReceipts: getCount(receiptResult) > 0,
          hasInventory: hasInventoryData(),
          hasBank: hasBankData()
        };

        return finalStatus;
      } catch (err) {
         if (isDev) {
           console.error('useOnboardingStatus: Exception in queryFn', err);
         }
         // Even if exception, return defaults to avoid UI crash
         return {
            hasPos: false, hasCollaborators: false, hasEmployees: false,
            hasRecipes: false, hasReceipts: false, hasInventory: false, hasBank: false
         };
      }
    },
    enabled: !!restaurantId,
    staleTime: 30000, // 30s per guidelines for critical data
    refetchOnMount: true, // Always refetch when component mounts
    refetchOnWindowFocus: true, // Refetch when window regains focus
  });

  // One step for the books. The accounting page has the full checklist.
  const accountingStep: OnboardingStep = {
    id: 'accounting',
    label: 'Start Your Books',
    description: 'A checklist shows each step: categories, bank rules, sales, payroll and loans.',
    path: '/accounting',
    category: 'finance',
    ctaText: 'Open the Checklist',
    isCompleted: accounting.data ? hasStartedBooks(accounting.data) : false,
  };

  const steps: OnboardingStep[] = [
    {
      id: 'pos',
      label: 'Connect a POS',
      description: 'See real sales, tips, and labor accuracy.',
      path: '/integrations',
      category: 'operations',
      ctaText: 'Connect POS',
      isCompleted: status?.hasPos ?? false,
      // Available in Starter - no featureKey
    },
    {
      id: 'collaborators',
      label: 'Invite Collaborators',
      description: 'Add partners or managers to the platform.',
      path: '/team',
      category: 'operations',
      ctaText: 'Invite Team',
      isCompleted: status?.hasCollaborators ?? false,
      // Available in Starter - no featureKey
    },
    {
      id: 'employees',
      label: 'Add Employees',
      description: 'Set up your staff for scheduling and performance.',
      path: '/employees',
      category: 'operations',
      ctaText: 'Add Staff',
      isCompleted: status?.hasEmployees ?? false,
      featureKey: 'scheduling',
      requiredTier: SUBSCRIPTION_FEATURES.scheduling.requiredTier,
    },
    {
      id: 'recipe',
      label: 'Add a Recipe',
      description: 'Track costs and menu profitability.',
      path: '/recipes',
      category: 'inventory',
      ctaText: 'Create Recipe',
      isCompleted: status?.hasRecipes ?? false,
      // Available in Starter - no featureKey
    },
    {
      id: 'receipt',
      label: 'Upload a Receipt',
      description: 'Auto-scan with OCR to update prices.',
      path: '/receipt-import',
      category: 'inventory',
      ctaText: 'Upload Receipt',
      isCompleted: status?.hasReceipts ?? false,
      featureKey: 'inventory_automation',
      requiredTier: SUBSCRIPTION_FEATURES.inventory_automation.requiredTier,
    },
    {
      id: 'inventory',
      label: 'Scan Inventory',
      description: 'Start tracking stock levels.',
      path: '/inventory',
      category: 'inventory',
      ctaText: 'Start Count',
      isCompleted: status?.hasInventory ?? false,
      // Available in Starter - no featureKey
    },
    {
      id: 'bank',
      label: 'Connect Bank',
      description: 'Automate P&L and expense tracking.',
      path: '/banking',
      category: 'finance',
      ctaText: 'Connect Bank',
      isCompleted: status?.hasBank ?? false,
      featureKey: 'financial_intelligence',
      requiredTier: SUBSCRIPTION_FEATURES.financial_intelligence.requiredTier,
    },
    // Without an answer the step would show as not done, so it waits for one.
    ...(accounting.data ? [accountingStep] : []),
  ];

  // The drawer counts the steps, so it waits for all of them.
  const isLoading = isStatusLoading || accounting.isLoading;
  const completedCount = steps.filter(s => s.isCompleted).length;
  const totalCount = steps.length;
  const percentage = Math.round((completedCount / totalCount) * 100);

  return {
    steps,
    completedCount,
    totalCount,
    percentage,
    isLoading,
    // Without the books the step is missing, and the percentage would be too high.
    error: error ?? (accounting.data ? null : accounting.error),
    refetch: () => Promise.all([refetch(), accounting.refetch()]),
  };
};
