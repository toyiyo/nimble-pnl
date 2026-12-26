import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { DatePicker } from '@/components/ui/date-picker';
import { Skeleton } from '@/components/ui/skeleton';
import { useReceiptImport, ReceiptLineItem, ReceiptImport } from '@/hooks/useReceiptImport';
import { useProducts } from '@/hooks/useProducts';
import { useSuppliers } from '@/hooks/useSuppliers';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useChartOfAccounts } from '@/hooks/useChartOfAccounts';
import { useCreateExpenseFromReceipt } from '@/hooks/useCreateExpenseFromReceipt';
import { useStableHandlers } from '@/hooks/useStableHandlers';
import { SearchableSupplierSelector } from '@/components/SearchableSupplierSelector';
import { ReceiptStatusBar, ReceiptItemRow, ReceiptBatchActions } from '@/components/receipt';
import type { CategoryQuickFill } from '@/components/receipt/ReceiptItemRow';
import {
  DATE_ERROR_ID,
  ReceiptExpenseSection,
  VENDOR_ERROR_ID,
  type ReceiptExpenseSectionMode,
} from '@/components/receipt/ReceiptExpenseSection';
import { ReceiptImagePanel } from '@/components/receipt-import/ReceiptImagePanel';
import {
  Package, CalendarIcon,
  AlertCircle, AlertTriangle, CheckCircle, ChevronDown, ChevronUp, X
} from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { format } from 'date-fns';
import { cn, formatCurrency } from '@/lib/utils';
import { buildReceiptReferencePattern } from '@/utils/receiptImportUtils';
import { parseDateOnly } from '@/lib/dateOnly';
import {
  EMPTY_RECEIPT_EXPENSE_DRAFT,
  expenseErrorMessage,
  hasActiveCogsAccount,
  hasActiveExpense,
  parseExpenseAmount,
  receiptExpenseAmount,
  pickDefaultExpenseCategoryId,
  validateReceiptExpense,
  type ReceiptExpenseDraft,
  type ReceiptExpenseErrors,
} from '@/lib/receiptExpense';

const normalizeDate = (d: string | null): string | null =>
  d ? String(d).split('T')[0] : null;

interface ReceiptMappingReviewProps {
  receiptId: string;
  onImportComplete: () => void;
}

type ConfidenceTier = 'auto-approved' | 'quick-review' | 'needs-attention';

type LineItemUpdates = Parameters<ReturnType<typeof useReceiptImport>['updateLineItemMapping']>[1];

/** No query or writer sets parsed_category. The value is always undefined. */
type ReceiptLineItemWithCategory = ReceiptLineItem & { parsed_category?: string };

// Determine tier based on confidence and mapping status
const getItemTier = (item: ReceiptLineItem): ConfidenceTier => {
  // Already resolved items (mapped or new_item with high confidence)
  if (item.mapping_status === 'mapped' || item.mapping_status === 'skipped') {
    return 'auto-approved';
  }
  if (item.mapping_status === 'new_item' && item.confidence_score && item.confidence_score >= 0.85) {
    return 'auto-approved';
  }
  
  // Items with moderate confidence or new_item status
  if (item.confidence_score && item.confidence_score >= 0.6) {
    return 'quick-review';
  }
  if (item.mapping_status === 'new_item') {
    return 'quick-review';
  }
  
  // Everything else needs attention
  return 'needs-attention';
};

// Category-based quick-fill options
const buildCategoryQuickFills = (normalizedCategory: string): CategoryQuickFill[] => {
  
  const quickFills: CategoryQuickFill[] = [];
  
  if (normalizedCategory.includes('beverage') || normalizedCategory.includes('drink') || normalizedCategory.includes('soda') || normalizedCategory.includes('juice')) {
    quickFills.push(
      { label: '12 fl oz can', sizeValue: 12, sizeUnit: 'fl oz', packageType: 'can' },
      { label: '16 fl oz bottle', sizeValue: 16, sizeUnit: 'fl oz', packageType: 'bottle' },
      { label: '20 fl oz bottle', sizeValue: 20, sizeUnit: 'fl oz', packageType: 'bottle' },
      { label: '2 L bottle', sizeValue: 2, sizeUnit: 'L', packageType: 'bottle' },
      { label: '1 gal jug', sizeValue: 1, sizeUnit: 'gal', packageType: 'jug' }
    );
  } else if (normalizedCategory.includes('dairy') || normalizedCategory.includes('yogurt') || normalizedCategory.includes('milk')) {
    quickFills.push(
      { label: '8 oz container', sizeValue: 8, sizeUnit: 'oz', packageType: 'container' },
      { label: '16 oz container', sizeValue: 16, sizeUnit: 'oz', packageType: 'container' },
      { label: '32 oz container', sizeValue: 32, sizeUnit: 'oz', packageType: 'container' },
      { label: '1 gal jug', sizeValue: 1, sizeUnit: 'gal', packageType: 'jug' }
    );
  } else if (normalizedCategory.includes('meat') || normalizedCategory.includes('poultry') || normalizedCategory.includes('chicken') || normalizedCategory.includes('beef')) {
    quickFills.push(
      { label: '1 lb package', sizeValue: 1, sizeUnit: 'lb', packageType: 'package' },
      { label: '2 lb package', sizeValue: 2, sizeUnit: 'lb', packageType: 'package' },
      { label: '5 lb package', sizeValue: 5, sizeUnit: 'lb', packageType: 'package' }
    );
  } else if (normalizedCategory.includes('cereal') || normalizedCategory.includes('cracker')) {
    quickFills.push(
      { label: '10 oz box', sizeValue: 10, sizeUnit: 'oz', packageType: 'box' },
      { label: '14 oz box', sizeValue: 14, sizeUnit: 'oz', packageType: 'box' },
      { label: '18 oz box', sizeValue: 18, sizeUnit: 'oz', packageType: 'box' }
    );
  } else if (normalizedCategory.includes('snack') || normalizedCategory.includes('chip')) {
    quickFills.push(
      { label: '7 oz bag', sizeValue: 7, sizeUnit: 'oz', packageType: 'bag' },
      { label: '10 oz bag', sizeValue: 10, sizeUnit: 'oz', packageType: 'bag' },
      { label: '13 oz bag', sizeValue: 13, sizeUnit: 'oz', packageType: 'bag' }
    );
  } else if (normalizedCategory.includes('condiment') || normalizedCategory.includes('sauce') || normalizedCategory.includes('ketchup')) {
    quickFills.push(
      { label: '12 oz bottle', sizeValue: 12, sizeUnit: 'oz', packageType: 'bottle' },
      { label: '20 oz bottle', sizeValue: 20, sizeUnit: 'oz', packageType: 'bottle' },
      { label: '32 oz bottle', sizeValue: 32, sizeUnit: 'oz', packageType: 'bottle' }
    );
  } else if (normalizedCategory.includes('pantry') || normalizedCategory.includes('rice') || normalizedCategory.includes('flour')) {
    quickFills.push(
      { label: '1 lb bag', sizeValue: 1, sizeUnit: 'lb', packageType: 'bag' },
      { label: '2 lb bag', sizeValue: 2, sizeUnit: 'lb', packageType: 'bag' },
      { label: '5 lb bag', sizeValue: 5, sizeUnit: 'lb', packageType: 'bag' }
    );
  } else if (normalizedCategory.includes('produce')) {
    quickFills.push(
      { label: '1 lb', sizeValue: 1, sizeUnit: 'lb' },
      { label: '2 lb bag', sizeValue: 2, sizeUnit: 'lb', packageType: 'bag' },
      { label: 'bunch', sizeValue: 1, sizeUnit: 'each', packageType: 'bunch' }
    );
  } else if (normalizedCategory.includes('bakery') || normalizedCategory.includes('bread')) {
    quickFills.push(
      { label: '20 oz loaf', sizeValue: 20, sizeUnit: 'oz', packageType: 'loaf' },
      { label: '24 oz loaf', sizeValue: 24, sizeUnit: 'oz', packageType: 'loaf' }
    );
  }
  
  return quickFills;
};

// Keyed by the quick-fill labels, not the raw OCR category, so the cache holds one entry per
// quick-fill group and does not grow with each new category text.
const categoryQuickFillsCache = new Map<string, CategoryQuickFill[]>();

/** Returns the same array for the same quick-fill group, so the memoized rows do not re-render. */
const getCategoryQuickFills = (category: string | undefined): CategoryQuickFill[] => {
  const built = buildCategoryQuickFills((category || '').toLowerCase());
  const key = built.map(quickFill => quickFill.label).join('|');
  const cached = categoryQuickFillsCache.get(key);
  if (cached) return cached;
  categoryQuickFillsCache.set(key, built);
  return built;
};

/** Downloads the receipt file with the user's token. Returns null on any failure. */
async function fetchReceiptFileBlob(url: string): Promise<Blob | null> {
  try {
    const { supabase } = await import('@/integrations/supabase/client');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return null;
    const response = await fetch(url, {
      headers: { 'Authorization': `Bearer ${session.access_token}` },
    });
    return response.ok ? await response.blob() : null;
  } catch (error) {
    console.error('Error fetching receipt file:', error);
    return null;
  }
}

export const ReceiptMappingReview: React.FC<ReceiptMappingReviewProps> = ({ 
  receiptId, 
  onImportComplete 
}) => {
  const [lineItems, setLineItems] = useState<ReceiptLineItem[]>([]);
  const [receiptDetails, setReceiptDetails] = useState<ReceiptImport | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [showAutoApproved, setShowAutoApproved] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [fileBlobUrl, setFileBlobUrl] = useState<string | null>(null);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | null>(null);
  const [isNewSupplier, setIsNewSupplier] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const needsAttentionRef = React.useRef<HTMLDivElement>(null);
  // In-flight (and most-recently-settled) handleItemUpdate writes, keyed by itemId, e.g. the SKU
  // field's onBlur commit. bulkImportLineItems re-reads receipt_line_items fresh from the DB, so
  // importing before these land would use stale values and silently drop the user's edit. Tracked
  // so handleBulkImport can await them.
  // Keyed by itemId (not a bare Set of promises) so a *failed* write's entry survives until a
  // later successful retry for the same item overwrites it — otherwise, once a write settles
  // (success or failure) before Import is clicked, a Set-based approach would already have
  // forgotten it, letting handleBulkImport proceed on a stale value despite the earlier failure.
  const pendingUpdatesRef = React.useRef<Map<string, Promise<boolean>>>(new Map());

  const { selectedRestaurant } = useRestaurantContext();
  const { getReceiptDetails, getReceiptLineItems, updateLineItemMapping, bulkImportLineItems, findSemanticDuplicate } = useReceiptImport();
  const { products } = useProducts(selectedRestaurant?.restaurant_id || null);
  const { suppliers, createSupplier } = useSuppliers();
  const { toast } = useToast();
  const { hasCapability, isResolved } = usePermissions();
  const canAddExpense = isResolved && hasCapability('edit:pending_outflows');
  const { accounts, loading: accountsLoading } = useChartOfAccounts(canAddExpense ? selectedRestaurant?.restaurant_id ?? null : null);
  const createExpense = useCreateExpenseFromReceipt();

  // Vendor and date come from receiptDetails, so the header controls and the expense agree.
  const [addExpense, setAddExpense] = useState(false);
  const [expenseDraft, setExpenseDraft] = useState<ReceiptExpenseDraft>(EMPTY_RECEIPT_EXPENSE_DRAFT);
  const [expenseErrors, setExpenseErrors] = useState<ReceiptExpenseErrors>({});
  const [expenseFormError, setExpenseFormError] = useState<string | null>(null);
  const categoryTouchedRef = React.useRef(false);

  const defaultCategoryId = useMemo(() => pickDefaultExpenseCategoryId(accounts), [accounts]);
  const hasCogsAccount = useMemo(() => hasActiveCogsAccount(accounts), [accounts]);
  // Hide the COGS hint while the accounts load, so it does not show for a moment.
  const showCogsWarning = !accountsLoading && !hasCogsAccount;
  // The expense fields lock while the expense saves or while the items import.
  const isExpenseBusy = createExpense.isPending || importing;

  const [bannerDismissed, setBannerDismissed] = useState(false);

  const restaurantId = selectedRestaurant?.restaurant_id;
  const semanticVendor = receiptDetails?.vendor_name ?? null;
  const semanticDate = normalizeDate(receiptDetails?.purchase_date ?? null);
  const semanticTotal = receiptDetails?.total_amount ?? null;

  const { data: semanticDup, isLoading: semanticDupLoading } = useQuery({
    queryKey: [
      'receipt-semantic-duplicate',
      restaurantId,
      receiptId,
      semanticVendor,
      semanticDate,
      semanticTotal,
    ],
    queryFn: () =>
      findSemanticDuplicate(restaurantId!, semanticVendor!, semanticDate!, Number(semanticTotal), receiptId),
    enabled: Boolean(restaurantId && receiptId && semanticVendor && semanticDate && semanticTotal != null),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });

  const isPDF = receiptDetails?.file_name?.toLowerCase().endsWith('.pdf') || false;
  const isImported = receiptDetails?.status === 'imported';
  // After import the vendor is read-only. A blank vendor stays editable, because an expense needs one.
  const isVendorLocked = isImported && Boolean(receiptDetails?.vendor_name?.trim());

  // Declared before the load effect, because loadData writes the amount after this reset.
  useEffect(() => {
    setAddExpense(false);
    setExpenseDraft(EMPTY_RECEIPT_EXPENSE_DRAFT);
    setExpenseErrors({});
    setExpenseFormError(null);
    categoryTouchedRef.current = false;
  }, [receiptId]);

  // Set the default category one time, and only if the user did not pick one.
  useEffect(() => {
    if (!defaultCategoryId || categoryTouchedRef.current) return;
    setExpenseDraft(prev => (prev.categoryId ? prev : { ...prev, categoryId: defaultCategoryId }));
  }, [receiptId, defaultCategoryId]);

  // Load data
  useEffect(() => {
    loadData();
  }, [receiptId]);

  // Reset banner dismissal whenever the receipt or matched duplicate changes
  // so a new warning surfaces instead of staying hidden from an earlier dismiss.
  useEffect(() => {
    setBannerDismissed(false);
  }, [receiptId, semanticDup?.id]);

  // loadData ignores a response for a receipt that is no longer open.
  const currentReceiptIdRef = React.useRef(receiptId);
  currentReceiptIdRef.current = receiptId;

  const loadData = async () => {
    const requestedReceiptId = receiptId;
    setLoading(true);
    
    if (fileBlobUrl) {
      URL.revokeObjectURL(fileBlobUrl);
      setFileBlobUrl(null);
    }
    
    const [details, items] = await Promise.all([
      getReceiptDetails(receiptId),
      getReceiptLineItems(receiptId)
    ]);
    if (currentReceiptIdRef.current !== requestedReceiptId) return;
    setReceiptDetails(details);
    setLineItems(items);
    if (details) {
      const amount = receiptExpenseAmount(details);
      setExpenseDraft(prev => ({ ...prev, amount }));
    }
    
    // Fetch receipt file with auth
    if (details?.raw_file_url) {
      const blob = await fetchReceiptFileBlob(details.raw_file_url);
      // A different receipt opened during the download. Drop this file.
      if (currentReceiptIdRef.current !== requestedReceiptId) return;
      if (blob) setFileBlobUrl(URL.createObjectURL(blob));
    }
    
    if (currentReceiptIdRef.current !== requestedReceiptId) return;
    setLoading(false);
  };

  // Cleanup blob URL
  useEffect(() => {
    return () => {
      if (fileBlobUrl) URL.revokeObjectURL(fileBlobUrl);
    };
  }, [fileBlobUrl]);

  // Initialize supplier from receipt details
  useEffect(() => {
    if (receiptDetails?.supplier_id && !selectedSupplierId) {
      setSelectedSupplierId(receiptDetails.supplier_id);
      const existingSupplier = suppliers.find(s => s.id === receiptDetails.supplier_id);
      setIsNewSupplier(!existingSupplier);
    }
  }, [receiptDetails?.supplier_id, suppliers, selectedSupplierId]);

  // Computed values
  const tieredItems = useMemo(() => {
    const tiers: Record<ConfidenceTier, ReceiptLineItem[]> = {
      'auto-approved': [],
      'quick-review': [],
      'needs-attention': [],
    };
    
    lineItems.forEach(item => {
      const tier = getItemTier(item);
      tiers[tier].push(item);
    });
    
    return tiers;
  }, [lineItems]);

  const mappedCount = lineItems.filter(item => item.mapping_status === 'mapped').length;
  const newItemsCount = lineItems.filter(item => item.mapping_status === 'new_item').length;
  const pendingCount = lineItems.filter(item => item.mapping_status === 'pending').length;
  const skippedCount = lineItems.filter(item => item.mapping_status === 'skipped').length;
  const readyCount = mappedCount + newItemsCount;

  // Helper to get linked items count
  const getLinkedItemsCount = useCallback((item: ReceiptLineItem) => {
    if (!item.parsed_name) return 0;
    return lineItems.filter(i => 
      i.parsed_name?.toLowerCase().trim() === item.parsed_name?.toLowerCase().trim()
    ).length;
  }, [lineItems]);

  // Handlers
  // Applies a successful write's updates to local state. Extracted to a standalone function
  // (rather than inlined in handleItemUpdate's .then callback) to keep handleItemUpdate's nesting
  // shallow: inlining `setLineItems(prev => prev.map(...))` inside `.then((success) => {...})`
  // inside `handleItemUpdate` put the `.map` callback 4 arrow-functions deep.
  const applyLineItemUpdate = (itemId: string, updates: Partial<ReceiptLineItem>) => {
    setLineItems(prev => prev.map(item =>
      item.id === itemId ? { ...item, ...updates } : item
    ));
  };

  const handleItemUpdate = (itemId: string, updates: LineItemUpdates): Promise<boolean> => {
    const writePromise = updateLineItemMapping(itemId, updates).then((success) => {
      if (success) {
        applyLineItemUpdate(itemId, updates);
        // Only clear this item's tracked entry if no newer write has since been queued for it
        // (a slower earlier write resolving after a newer one was issued must not clobber it).
        if (pendingUpdatesRef.current.get(itemId) === writePromise) {
          pendingUpdatesRef.current.delete(itemId);
        }
      }
      // On failure, deliberately leave the (already-settled) entry in the map — see the
      // pendingUpdatesRef declaration comment above for why.
      return success;
    });
    pendingUpdatesRef.current.set(itemId, writePromise);
    return writePromise;
  };

  const handleMappingChange = (itemId: string, productId: string | null) => {
    const currentItem = lineItems.find(i => i.id === itemId);
    
    if (productId === 'new_item') {
      handleItemUpdate(itemId, { matched_product_id: null, mapping_status: 'new_item' });
    } else if (productId === 'skip') {
      handleItemUpdate(itemId, { matched_product_id: null, mapping_status: 'skipped' });
    } else {
      const matchedProduct = products.find(p => p.id === productId);
      handleItemUpdate(itemId, { 
        matched_product_id: productId, 
        mapping_status: 'mapped',
        parsed_unit: matchedProduct?.uom_purchase || undefined
      });
    }

    // Auto-apply to matching items
    if (currentItem?.parsed_name) {
      const matchingItems = lineItems.filter(item => 
        item.id !== itemId &&
        item.mapping_status === 'pending' &&
        item.parsed_name?.toLowerCase().trim() === currentItem.parsed_name?.toLowerCase().trim()
      );

      if (matchingItems.length > 0) {
        matchingItems.forEach(item => {
          if (productId === 'new_item') {
            handleItemUpdate(item.id, { matched_product_id: null, mapping_status: 'new_item' });
          } else if (productId === 'skip') {
            handleItemUpdate(item.id, { matched_product_id: null, mapping_status: 'skipped' });
          } else {
            const matchedProduct = products.find(p => p.id === productId);
            handleItemUpdate(item.id, { 
              matched_product_id: productId, 
              mapping_status: 'mapped',
              parsed_unit: matchedProduct?.uom_purchase || undefined
            });
          }
        });

        toast({
          title: "Applied to matching items",
          description: `Also updated ${matchingItems.length} other "${currentItem.parsed_name}" item(s)`,
        });
      }
    }
  };

  const handleQuantityChange = (itemId: string, quantity: number) => {
    // Force recalculation of unit price during import by clearing stored unit_price
    handleItemUpdate(itemId, { 
      parsed_quantity: quantity,
      unit_price: null 
    });
  };

  const handlePriceChange = (itemId: string, price: number) => {
    // Force recalculation of unit price during import by clearing stored unit_price
    handleItemUpdate(itemId, { 
      parsed_price: price,
      unit_price: null 
    });
  };

  const handleNameChange = (itemId: string, name: string) => {
    handleItemUpdate(itemId, { parsed_name: name });
  };

  const handlePackageTypeChange = (itemId: string, packageType: string) => {
    handleItemUpdate(itemId, { package_type: packageType });
  };

  const handleSizeValueChange = (itemId: string, sizeValue: number) => {
    handleItemUpdate(itemId, { size_value: sizeValue });
  };

  const handleSizeUnitChange = (itemId: string, sizeUnit: string) => {
    handleItemUpdate(itemId, { size_unit: sizeUnit });
  };

  const handleSkuChange = (itemId: string, sku: string) => {
    handleItemUpdate(itemId, { parsed_sku: sku });
    
    if (sku && sku.length >= 3) {
      const matchedProduct = products.find(p => p.sku?.toLowerCase() === sku.toLowerCase());
      if (matchedProduct) {
        handleMappingChange(itemId, matchedProduct.id);
        toast({ title: "Product Matched", description: `Matched to "${matchedProduct.name}" by SKU` });
      }
    }
  };

  const handleApplySuggestion = (item: ReceiptLineItem, field: 'size' | 'package' | 'all') => {
    const updates: LineItemUpdates = {};
    
    if ((field === 'size' || field === 'all') && item.suggested_size_value) {
      updates.size_value = item.suggested_size_value;
      if (item.suggested_size_unit) updates.size_unit = item.suggested_size_unit;
    }
    if ((field === 'package' || field === 'all') && item.suggested_package_type) {
      updates.package_type = item.suggested_package_type;
    }

    if (Object.keys(updates).length > 0) {
      handleItemUpdate(item.id, updates);
      toast({ title: "Applied from catalog", description: "Used size/package info from matched product" });
    }
  };

  const handleQuickFill = (itemId: string, quickFill: { sizeValue: number; sizeUnit: string; packageType?: string }) => {
    const updates: LineItemUpdates = {
      size_value: quickFill.sizeValue,
      size_unit: quickFill.sizeUnit,
    };
    if (quickFill.packageType) updates.package_type = quickFill.packageType;
    handleItemUpdate(itemId, updates);
  };

  const rowHandlers = useStableHandlers({
    onMappingChange: handleMappingChange,
    onQuantityChange: handleQuantityChange,
    onPriceChange: handlePriceChange,
    onNameChange: handleNameChange,
    onPackageTypeChange: handlePackageTypeChange,
    onSizeValueChange: handleSizeValueChange,
    onSizeUnitChange: handleSizeUnitChange,
    onSkuChange: handleSkuChange,
    onApplySuggestion: handleApplySuggestion,
    onQuickFill: handleQuickFill,
  });

  const handleSupplierChange = async (supplierIdOrName: string, isNew: boolean) => {
    try {
      const { supabase } = await import('@/integrations/supabase/client');
      let supplierId: string;
      let supplierName: string;

      if (isNew) {
        const newSupplier = await createSupplier({ name: supplierIdOrName, is_active: true });
        if (!newSupplier) throw new Error('Failed to create supplier');
        
        supplierId = newSupplier.id;
        supplierName = newSupplier.name;
        setIsNewSupplier(true);
        toast({ title: "New Supplier Created", description: `"${supplierName}" has been added` });
      } else {
        const supplier = suppliers.find(s => s.id === supplierIdOrName);
        if (!supplier) throw new Error('Supplier not found');
        
        supplierId = supplier.id;
        supplierName = supplier.name;
        setIsNewSupplier(false);
      }

      const { error } = await supabase
        .from('receipt_imports')
        .update({ vendor_name: supplierName, supplier_id: supplierId })
        .eq('id', receiptId);

      if (error) throw error;

      setReceiptDetails(prev => prev ? { ...prev, vendor_name: supplierName, supplier_id: supplierId } : null);
      setSelectedSupplierId(supplierId);
      setExpenseErrors(prev => ({ ...prev, vendor: undefined }));
    } catch (error) {
      console.error('Error updating supplier:', error);
      toast({ title: "Error", description: "Failed to update supplier", variant: "destructive" });
    }
  };

  const handlePurchaseDateChange = async (date: Date | undefined) => {
    if (!date) return;

    try {
      const { supabase } = await import('@/integrations/supabase/client');
      const dateString = format(date, 'yyyy-MM-dd');

      const { error } = await supabase
        .from('receipt_imports')
        .update({ purchase_date: dateString })
        .eq('id', receiptId);

      if (error) throw error;

      // If already imported, cascade date change to inventory transactions
      if (isImported) {
        const { error: txError } = await supabase
          .from('inventory_transactions')
          .update({ transaction_date: dateString })
          .eq('restaurant_id', selectedRestaurant?.restaurant_id)
          .like('reference_id', buildReceiptReferencePattern(receiptId));

        if (txError) {
          console.error('Error cascading date to transactions:', txError);
          toast({
            title: "Partial Update",
            description: `Purchase date updated, but failed to update inventory transaction dates.`,
            variant: "destructive"
          });
        } else {
          toast({
            title: "Purchase Date Updated",
            description: `Set to ${format(date, 'PPP')}. Inventory transaction dates also updated.`
          });
        }
      } else {
        toast({ title: "Purchase Date Updated", description: `Set to ${format(date, 'PPP')}` });
      }

      setReceiptDetails(prev => prev ? { ...prev, purchase_date: dateString } : null);
      setExpenseErrors(prev => ({ ...prev, date: undefined }));
    } catch (error) {
      console.error('Error updating purchase date:', error);
      toast({ title: "Error", description: "Failed to update purchase date", variant: "destructive" });
    }
  };

  const expenseMode: ReceiptExpenseSectionMode = (() => {
    if (!canAddExpense || !receiptDetails) return 'hidden';
    if (hasActiveExpense(receiptDetails)) return 'linked';
    return isImported ? 'after-import' : 'before-import';
  })();
  const importWithExpense = addExpense && expenseMode === 'before-import';

  const handleExpenseDraftChange = (patch: Partial<ReceiptExpenseDraft>) => {
    if ('categoryId' in patch) categoryTouchedRef.current = true;
    setExpenseDraft(prev => ({ ...prev, ...patch }));
    if ('amount' in patch) setExpenseErrors(prev => ({ ...prev, amount: undefined }));
  };

  /** Shows the field errors and returns false when the draft is not valid. */
  const checkExpenseDraft = (): boolean => {
    const errors = validateReceiptExpense(expenseDraft, receiptDetails?.vendor_name, receiptDetails?.purchase_date);
    setExpenseErrors(errors);
    setExpenseFormError(null);
    if (Object.keys(errors).length === 0) return true;
    document.getElementById('receipt-expense-section')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    if (errors.amount) document.getElementById('receipt-expense-amount')?.focus();
    return false;
  };

  /** True while the receipt that started an async step is still the open receipt. */
  const isStillOpen = (requestedReceiptId: string) => currentReceiptIdRef.current === requestedReceiptId;

  /** Creates the expense with the current vendor and date. Returns the amount. */
  const createReceiptExpense = async (): Promise<number> => {
    const requestedReceiptId = receiptId;
    const amount = parseExpenseAmount(expenseDraft.amount) ?? 0;
    const expenseId = await createExpense.mutateAsync({
      receiptId,
      vendorName: receiptDetails?.vendor_name ?? '',
      amount,
      issueDate: normalizeDate(receiptDetails?.purchase_date ?? null) ?? '',
      categoryId: expenseDraft.categoryId,
      paymentMethod: expenseDraft.paymentMethod,
      referenceNumber: expenseDraft.referenceNumber,
    });
    // Keep the new link in local state. If the refetch fails, the form must not offer a second save.
    // Skip it when another receipt opened during the save: this expense does not belong to it.
    if (isStillOpen(requestedReceiptId)) {
      setReceiptDetails(prev =>
        prev ? { ...prev, pending_outflow: { id: expenseId, amount, status: 'pending' } } : prev,
      );
    }
    return amount;
  };

  /**
   * Refetches only the receipt details. Do not call loadData(): it shows the skeleton.
   * A local 'imported' status stays: the status write can fail after the stock import succeeds,
   * and a second import adds the stock again.
   */
  const refreshReceiptDetails = async () => {
    const requestedReceiptId = receiptId;
    const details = await getReceiptDetails(requestedReceiptId);
    if (!details || !isStillOpen(requestedReceiptId)) return;
    setReceiptDetails(prev =>
      prev?.status === 'imported' ? { ...details, status: 'imported' } : details,
    );
  };

  const handleSaveExpense = async () => {
    if (!checkExpenseDraft()) return;
    const requestedReceiptId = receiptId;
    try {
      const amount = await createReceiptExpense();
      toast({ title: `Added ${formatCurrency(amount)} to expenses` });
      if (isStillOpen(requestedReceiptId)) setExpenseFormError(null);
    } catch (error) {
      if (isStillOpen(requestedReceiptId)) setExpenseFormError(expenseErrorMessage(error));
    }
    await refreshReceiptDetails();
  };

  const handleBulkImport = async () => {
    if (importWithExpense && !checkExpenseDraft()) {
      toast({ title: "Fix the expense fields before import.", variant: "destructive" });
      return;
    }
    setImporting(true);
    try {
      // Wait for any in-flight field edits (e.g. a SKU/Barcode onBlur commit) to land before
      // bulkImportLineItems re-reads receipt_line_items from the DB, so a click-right-after-blur
      // can't race the import into using a stale value. A failed write must abort the import —
      // otherwise the re-read falls back to the stale DB value, the exact race this guard exists
      // to prevent.
      const results = await Promise.allSettled(pendingUpdatesRef.current.values());
      const hasFailedUpdate = results.some(
        (r) => r.status === 'rejected' || (r.status === 'fulfilled' && r.value === false),
      );
      if (hasFailedUpdate) {
        toast({
          title: "Unsaved changes",
          description: "Fix the failed item update before importing.",
          variant: "destructive",
        });
        return;
      }

      const requestedReceiptId = receiptId;
      const importResult = await bulkImportLineItems(requestedReceiptId);
      if (!importResult) return;
      // Another receipt can open during an async step. Change or close the view only for this
      // receipt. The expense for this receipt is still created.
      // Mark the receipt as imported now. If the expense step and the refetch both fail,
      // the import button must not stay enabled, because a second import adds the stock again.
      if (isStillOpen(requestedReceiptId)) {
        setReceiptDetails(prev => prev ? { ...prev, status: 'imported' } : prev);
      }
      if (!importWithExpense) {
        if (isStillOpen(requestedReceiptId)) onImportComplete();
        return;
      }

      try {
        const amount = await createReceiptExpense();
        // Keep the import warning visible: the toast store shows one toast at a time.
        toast(
          importResult === 'partial'
            ? {
                title: `Added ${formatCurrency(amount)} to expenses. The import has warnings.`,
                description: 'Some items were skipped or the receipt status did not save. Check the receipt.',
                variant: 'destructive',
              }
            : { title: `Imported and added ${formatCurrency(amount)} to expenses` },
        );
        if (isStillOpen(requestedReceiptId)) onImportComplete();
      } catch (error) {
        // The import is done. Keep the draft and show the recovery path.
        if (!isStillOpen(requestedReceiptId)) return;
        setExpenseFormError(expenseErrorMessage(error));
        await refreshReceiptDetails();
      }
    } finally {
      setImporting(false);
    }
  };

  const handleBatchAcceptAll = (itemIds: string[]) => {
    itemIds.forEach(id => {
      const item = lineItems.find(i => i.id === id);
      if (item && item.mapping_status === 'pending') {
        handleItemUpdate(id, { mapping_status: 'new_item' });
      }
    });
  };

  const handleBatchSetPackageType = (itemIds: string[], packageType: string) => {
    itemIds.forEach(id => {
      handleItemUpdate(id, { package_type: packageType });
    });
  };

  // Auto-scroll to needs attention section
  const handleReviewItems = useCallback(() => {
    needsAttentionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // Select the first needs-attention item
    const firstNeedsAttention = tieredItems['needs-attention'][0];
    if (firstNeedsAttention) {
      setSelectedItemId(firstNeedsAttention.id);
    }
  }, [tieredItems]);

  if (loading) {
    return (
      <Card className="w-full max-w-6xl mx-auto">
        <CardContent className="p-6 space-y-4">
          <div className="flex items-center gap-3">
            <Skeleton className="h-8 w-8 rounded" />
            <Skeleton className="h-6 w-48" />
          </div>
          <Skeleton className="h-2 w-full" />
          <div className="space-y-3">
            {[1, 2, 3].map(i => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        </CardContent>
      </Card>
    );
  }

  let semanticDupCreatedDisplay = 'an earlier date';
  try {
    if (semanticDup) semanticDupCreatedDisplay = format(new Date(semanticDup.created_at), 'MMM d, yyyy');
  } catch { /* malformed date — keep fallback */ }

  return (
    <div className="w-full max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Receipt Image/PDF Column - Sticky with zoom/pan */}
      {receiptDetails?.raw_file_url && (
        <ReceiptImagePanel
          fileUrl={fileBlobUrl}
          fileName={receiptDetails?.file_name}
          isPDF={isPDF}
          className="lg:col-span-1"
          onError={() => setImageError(true)}
        />
      )}
      
      {/* Main Content Column */}
      <Card className={receiptDetails?.raw_file_url ? "lg:col-span-2" : "lg:col-span-3"}>
        {/* Status Bar */}
        <ReceiptStatusBar
          vendorName={receiptDetails?.vendor_name || null}
          purchaseDate={receiptDetails?.purchase_date ? format(new Date(receiptDetails.purchase_date), 'MMM d, yyyy') : null}
          totalAmount={receiptDetails?.total_amount || null}
          readyCount={readyCount}
          needsReviewCount={pendingCount}
          skippedCount={skippedCount}
          totalCount={lineItems.length}
          isImporting={importing}
          isImported={isImported}
          onImport={handleBulkImport}
          importLabel={importWithExpense ? 'Import + add expense' : undefined}
          showAutoApproved={showAutoApproved}
          onToggleAutoApproved={() => setShowAutoApproved(!showAutoApproved)}
          onReviewItems={handleReviewItems}
        />

        <CardContent className="space-y-6 pt-6">
          {/* Vendor & Date Section */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-muted/30 rounded-lg">
            <div className="space-y-2">
              <label className="text-sm font-medium text-muted-foreground">Vendor</label>
              {isVendorLocked ? (
                <div className="h-10 flex items-center px-3 text-[14px] bg-muted/30 border border-border/40 rounded-lg text-muted-foreground">
                  {receiptDetails?.vendor_name}
                </div>
              ) : (
                <SearchableSupplierSelector
                  value={selectedSupplierId || undefined}
                  onValueChange={handleSupplierChange}
                  suppliers={suppliers}
                  placeholder="Select or create supplier..."
                  showNewIndicator={isNewSupplier}
                  disabled={isExpenseBusy}
                  ariaInvalid={Boolean(expenseErrors.vendor)}
                  ariaDescribedBy={expenseErrors.vendor ? VENDOR_ERROR_ID : undefined}
                />
              )}
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium text-muted-foreground flex items-center gap-1">
                <CalendarIcon className="h-3.5 w-3.5" />
                Purchase Date
              </label>
              <DatePicker
                value={receiptDetails?.purchase_date ? parseDateOnly(receiptDetails.purchase_date) : undefined}
                onChange={handlePurchaseDateChange}
                disabled={(date) => date > new Date() || date < new Date("2000-01-01")}
              >
                <Button
                  variant="outline"
                  aria-label="Select purchase date"
                  aria-invalid={expenseErrors.date ? true : undefined}
                  aria-describedby={expenseErrors.date ? DATE_ERROR_ID : undefined}
                  disabled={importing}
                  className={cn(
                    "w-full justify-start text-left font-normal",
                    !receiptDetails?.purchase_date && "text-muted-foreground"
                  )}
                >
                  {receiptDetails?.purchase_date
                    ? format(parseDateOnly(receiptDetails.purchase_date), 'PPP')
                    : 'Pick a date'}
                  {receiptDetails?.purchase_date && (
                    <CheckCircle className="ml-auto h-4 w-4 text-green-600" aria-hidden="true" />
                  )}
                </Button>
              </DatePicker>
            </div>
          </div>

          <ReceiptExpenseSection
            mode={expenseMode}
            open={addExpense}
            onOpenChange={setAddExpense}
            draft={expenseDraft}
            onDraftChange={handleExpenseDraftChange}
            errors={expenseErrors}
            formError={expenseFormError}
            vendorName={receiptDetails?.vendor_name}
            purchaseDate={receiptDetails?.purchase_date}
            linkedAmount={receiptDetails?.pending_outflow?.amount}
            showCogsWarning={showCogsWarning}
            isBusy={isExpenseBusy}
            onSave={handleSaveExpense}
          />

          {/* Batch Actions */}
          <ReceiptBatchActions
            lineItems={lineItems}
            onAcceptAll={handleBatchAcceptAll}
            onSetPackageType={handleBatchSetPackageType}
            isImported={isImported}
          />

          <Separator />

          {/* Semantic Duplicate Banner */}
          {semanticDupLoading ? (
            <Skeleton
              data-testid="semantic-dup-skeleton"
              className="h-14 w-full rounded-xl"
            />
          ) : semanticDup && !bannerDismissed ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-between gap-3 p-3 rounded-xl bg-warning/10 border border-warning/20"
            >
              <div className="flex items-center gap-3 min-w-0">
                <AlertTriangle className="h-4 w-4 text-warning shrink-0" aria-hidden="true" />
                <div className="text-[13px] text-foreground min-w-0">
                  <div className="font-medium truncate">
                    Similar receipt already uploaded
                  </div>
                  <div className="text-muted-foreground truncate">
                    {semanticDup.vendor_name ?? 'Unknown vendor'} —{' '}
                    {semanticDup.total_amount != null
                      ? `$${semanticDup.total_amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                      : '—'}
                    {' on '}
                    {semanticDupCreatedDisplay}
                    {' · '}
                    <Link
                      to={`/receipt-import?receipt=${semanticDup.id}`}
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      View
                    </Link>
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label="Dismiss duplicate warning"
                onClick={() => setBannerDismissed(true)}
                className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          {/* Needs Attention Section */}
          {tieredItems['needs-attention'].length > 0 && (
            <section ref={needsAttentionRef} className="space-y-3 scroll-mt-24">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-amber-500" />
                <h3 className="font-semibold">Needs Attention</h3>
                <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
                  {tieredItems['needs-attention'].length}
                </Badge>
              </div>
              <div className="space-y-2">
                {tieredItems['needs-attention'].map((item, index) => (
                  <ReceiptItemRow
                    key={item.id}
                    item={item}
                    index={index}
                    tier="needs-attention"
                    linkedCount={getLinkedItemsCount(item)}
                    products={products}
                    isImported={isImported}
                    {...rowHandlers}
                    categoryQuickFills={getCategoryQuickFills((item as ReceiptLineItemWithCategory).parsed_category)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Quick Review Section */}
          {tieredItems['quick-review'].length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-blue-500" />
                <h3 className="font-semibold">Quick Review</h3>
                <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
                  {tieredItems['quick-review'].length}
                </Badge>
              </div>
              <div className="space-y-2">
                {tieredItems['quick-review'].map((item, index) => (
                  <ReceiptItemRow
                    key={item.id}
                    item={item}
                    index={index}
                    tier="quick-review"
                    linkedCount={getLinkedItemsCount(item)}
                    products={products}
                    isImported={isImported}
                    {...rowHandlers}
                    categoryQuickFills={getCategoryQuickFills((item as ReceiptLineItemWithCategory).parsed_category)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Auto-Approved Section (Collapsible) */}
          {tieredItems['auto-approved'].length > 0 && (
            <section className="space-y-3">
              <button
                onClick={() => setShowAutoApproved(!showAutoApproved)}
                className="flex items-center gap-2 w-full text-left"
                aria-expanded={showAutoApproved}
              >
                <CheckCircle className="h-4 w-4 text-green-500" />
                <h3 className="font-semibold">Ready to Import</h3>
                <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200">
                  {tieredItems['auto-approved'].length}
                </Badge>
                <span className="text-xs text-muted-foreground ml-auto">
                  {showAutoApproved ? 'Hide' : 'Show'}
                </span>
                {showAutoApproved ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
              
              {showAutoApproved && (
                <div className="space-y-2">
                  {tieredItems['auto-approved'].map((item, index) => (
                    <ReceiptItemRow
                      key={item.id}
                      item={item}
                      index={index}
                      tier="auto-approved"
                      linkedCount={getLinkedItemsCount(item)}
                      products={products}
                      isImported={isImported}
                      {...rowHandlers}
                      categoryQuickFills={getCategoryQuickFills((item as ReceiptLineItemWithCategory).parsed_category)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Empty state */}
          {lineItems.length === 0 && (
            <div className="text-center py-12">
              <Package className="h-12 w-12 mx-auto text-muted-foreground/50 mb-4" />
              <p className="text-muted-foreground">No items found in this receipt</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
