import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import type { InfiniteData } from "@tanstack/react-query";
import type { UnifiedSaleItem } from "@/types/pos";

// The page shape of the useUnifiedSales infinite query.
interface UnifiedSalesPage {
  sales: UnifiedSaleItem[];
  hasMore: boolean;
}

// The optimistic update writes chart_account without an id. It also writes
// null to the three AI suggestion fields.
type OptimisticSale = Omit<
  UnifiedSaleItem,
  'chart_account' | 'suggested_category_id' | 'ai_confidence' | 'ai_reasoning'
> & {
  suggested_category_id?: string | null;
  ai_confidence?: UnifiedSaleItem['ai_confidence'] | null;
  ai_reasoning?: string | null;
  chart_account?: { account_name: string; account_code: string };
};

export const useCategorizePosSale = (restaurantId: string | null) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      saleId,
      categoryId,
      accountInfo,
    }: {
      saleId: string;
      categoryId: string;
      accountInfo?: { account_name: string; account_code: string };
    }) => {
      const { data, error } = await supabase.rpc('categorize_pos_sale', {
        p_sale_id: saleId,
        p_category_id: categoryId,
      });

      if (error) throw error;
      return { data, saleId, categoryId, accountInfo };
    },
    onMutate: async ({ saleId, categoryId, accountInfo }) => {
      // Cancel any outgoing refetches
      await queryClient.cancelQueries({ queryKey: ['unified-sales', restaurantId] });

      // Snapshot the previous value
      const previousSales = queryClient.getQueryData(['unified-sales', restaurantId]);

      // Optimistically update the cache for the infinite query shape
      queryClient.setQueryData(['unified-sales', restaurantId], (old: InfiniteData<UnifiedSalesPage> | undefined) => {
        if (!old?.pages) return old;

        return {
          ...old,
          pages: old.pages.map((page: UnifiedSalesPage) => ({
            ...page,
            sales: Array.isArray(page.sales)
              ? page.sales.map((sale: UnifiedSaleItem): OptimisticSale => {
                  if (sale.id === saleId) {
                    return {
                      ...sale,
                      category_id: categoryId,
                      is_categorized: true,
                      suggested_category_id: null,
                      ai_confidence: null,
                      ai_reasoning: null,
                      chart_account: accountInfo || sale.chart_account,
                    };
                  }
                  return sale;
                })
              : page.sales,
          })),
        };
      });

      return { previousSales };
    },
    onError: (error: Error, variables, context) => {
      // Rollback on error
      if (context?.previousSales) {
        queryClient.setQueryData(['unified-sales', restaurantId], context.previousSales);
      }
      toast.error(`Failed to categorize sale: ${error.message}`);
    },
    onSuccess: () => {
      // Invalidate related queries for consistency
      queryClient.invalidateQueries({ queryKey: ['unified-sales'] });
      if (restaurantId) {
        queryClient.invalidateQueries({ queryKey: ['unified-sales', restaurantId] });
      }
      queryClient.invalidateQueries({ queryKey: ['unified-sales-grouped'] });
      queryClient.invalidateQueries({
        queryKey: restaurantId ? ['unified-sales-totals', restaurantId] : ['unified-sales-totals'],
      });
      queryClient.invalidateQueries({ queryKey: ['income-statement'] });
      queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
      toast.success("Sale categorized successfully.");
    },
  });
};
