import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Plus, Search, Package, AlertTriangle, Edit, Trash2, ArrowRightLeft, Trash, Download, X, ArrowUpDown, FileSpreadsheet, FileText, Zap, Camera, Keyboard } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { MetricIcon } from '@/components/MetricIcon';
import { PageHeader } from '@/components/PageHeader';
import { SmartBarcodeScanner } from '@/components/SmartBarcodeScanner';
import { OCRBarcodeScanner } from '@/components/OCRBarcodeScanner';
import { KeyboardBarcodeScanner } from '@/components/KeyboardBarcodeScanner';
import { ImageCapture } from '@/components/ImageCapture';
import { ProductCard } from '@/components/ProductCard';
import { ProductUpdateDialog } from '@/components/ProductUpdateDialog';
import { DeleteProductDialog } from '@/components/DeleteProductDialog';
import { WasteDialog } from '@/components/WasteDialog';
import { TransferDialog } from '@/components/TransferDialog';
import { QuickInventoryDialog } from '@/components/QuickInventoryDialog';
import { RestaurantSelector } from '@/components/RestaurantSelector';
import { ProductRecipeUsage } from '@/components/ProductRecipeUsage';
import { ReconciliationHistory } from '@/components/ReconciliationHistory';
import { ReconciliationSession } from '@/components/ReconciliationSession';
import { ReconciliationSummary } from '@/components/ReconciliationSummary';
import { useReconciliation } from '@/hooks/useReconciliation';
import { InventorySettings } from '@/components/InventorySettings';
import { InventoryValueBadge } from '@/components/InventoryValueBadge';
import { VirtualizedProductGrid } from '@/components/inventory/VirtualizedProductGrid';
import { ScanSessionView } from '@/components/inventory/ScanSessionView';
import { useProducts, CreateProductData, Product } from '@/hooks/useProducts';
import { useInventoryAudit } from '@/hooks/useInventoryAudit';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import type { UserRestaurant } from '@/hooks/useRestaurants';
import { useAuth } from '@/hooks/useAuth';
import { useInventoryMetrics } from '@/hooks/useInventoryMetrics';
import { useInventoryAlerts } from '@/hooks/useInventoryAlerts';
import { useAllProductRecipes } from '@/hooks/useAllProductRecipes';
import { supabase } from '@/integrations/supabase/client';
import { describeStorageError } from '@/lib/storageError';
import { useToast } from '@/hooks/use-toast';
import { productLookupService, ProductLookupResult } from '@/services/productLookupService';
import { ProductEnhancementService } from '@/services/productEnhancementService';
import { ocrService } from '@/services/ocrService';
import { cn } from '@/lib/utils';
import { formatInventoryLevel } from '@/lib/inventoryDisplay';
import { exportToCSV, generateCSVFilename } from '@/utils/csvExport';
import { generateTablePDF } from '@/utils/pdfExport';
import { buildQuickInventoryAudit, type QuickEntrySource } from '@/utils/quickInventoryAudit';
import { uploadBlobBytes } from '@/lib/storageUpload';

/** The fields that the grok-ocr edge function asks the model to return in `structuredData`. */
interface GrokOcrStructuredData {
  brand?: string;
  productName?: string;
  sizeValue?: string | number | null;
  sizeUnit?: string | null;
  packageDescription?: string;
  supplier?: string;
  batchLot?: string;
  upcBarcode?: string;
  ingredients?: string;
  nutritionFacts?: string;
}

/** The response body of the grok-ocr edge function. */
interface GrokOcrResponse {
  text: string;
  confidence: number;
  structuredData?: GrokOcrStructuredData | null;
}

export const Inventory: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const { selectedRestaurant, setSelectedRestaurant, restaurants, loading: restaurantsLoading, createRestaurant, canCreateRestaurant } = useRestaurantContext();
  const { toast } = useToast();
  
  const { products, loading, createProduct, updateProductWithQuantity, deleteProduct, findProductByGtin, refetchProducts } = useProducts(selectedRestaurant?.restaurant_id || null);
  const { updateProductStockWithAudit } = useInventoryAudit();
  const inventoryMetrics = useInventoryMetrics(selectedRestaurant?.restaurant_id || null, products);
  const { lowStockItems: lowStockProducts, exportLowStockCSV } = useInventoryAlerts(selectedRestaurant?.restaurant_id || null);
  const { recipesByProduct } = useAllProductRecipes(selectedRestaurant?.restaurant_id || null);
  
  const [searchTerm, setSearchTerm] = useState('');
  const [showUpdateDialog, setShowUpdateDialog] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [lookupResult, setLookupResult] = useState<ProductLookupResult | null>(null);
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lastScannedGtin, setLastScannedGtin] = useState<string>('');
  const [currentMode, setCurrentMode] = useState<'scanner' | 'image'>('scanner');
  const [scannerType, setScannerType] = useState<'camera' | 'ai-ocr' | 'keyboard'>('camera');
  // Incrementing this key forces ScanSessionView to remount after endSession(), giving the user
  // a fresh scanning session without needing to switch scanner types or leave the page.
  const [scanSessionKey, setScanSessionKey] = useState(0);
  const [capturedImage, setCapturedImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [productToDelete, setProductToDelete] = useState<Product | null>(null);
  const [showWasteDialog, setShowWasteDialog] = useState(false);
  const [showTransferDialog, setShowTransferDialog] = useState(false);
  const [wasteProduct, setWasteProduct] = useState<Product | null>(null);
  const [transferProduct, setTransferProduct] = useState<Product | null>(null);
  const [activeTab, setActiveTab] = useState('products');
  const [showQuickInventoryDialog, setShowQuickInventoryDialog] = useState(false);
  const [quickInventoryProduct, setQuickInventoryProduct] = useState<Product | null>(null);
  const [scanMode, setScanMode] = useState<'add' | 'reconcile'>('add');
  const [quickEntrySource, setQuickEntrySource] = useState<QuickEntrySource>('scan');
  
  // Filter and sorting state
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [stockStatusFilter, setStockStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'name' | 'stock' | 'cost' | 'inventoryCost' | 'inventoryValue' | 'category' | 'updated'>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [isExporting, setIsExporting] = useState(false);
  
  // Check for ?create=true query parameter to open product dialog from recipes
  useEffect(() => {
    if (searchParams.get('create') === 'true') {
      handleCreateManually();
      // Remove the query parameter
      searchParams.delete('create');
      setSearchParams(searchParams);
    }
  }, [searchParams, setSearchParams]);

  // Handler to close quick inventory dialog and clear product state.
  // Resetting scanMode here (not only at each open site) keeps "a session starts
  // in 'add' mode" a single invariant, so a future entry point that forgets to
  // reset cannot inherit a leftover 'reconcile' selection.
  const handleCloseQuickInventoryDialog = (open: boolean) => {
    setShowQuickInventoryDialog(open);
    if (!open) {
      setQuickInventoryProduct(null);
      setScanMode('add');
    }
  };
  const [reconciliationView, setReconciliationView] = useState<'history' | 'session' | 'summary'>('history');
  const { activeSession, startReconciliation, resumeReconciliation, refreshSession } = useReconciliation(selectedRestaurant?.restaurant_id || null);

  // Check if user has permission to delete products
  const canDeleteProducts = ['owner', 'manager', 'operations_manager'].includes(selectedRestaurant?.role || '');
  
  // Get unique categories from products
  const categories = useMemo(() => 
    ['all', ...new Set(products.map(p => p.category).filter(Boolean))].sort(),
    [products]
  );
  
  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchTerm) count++;
    if (categoryFilter !== 'all') count++;
    if (stockStatusFilter !== 'all') count++;
    if (sortBy !== 'name') count++;
    if (sortDirection !== 'asc') count++;
    return count;
  }, [searchTerm, categoryFilter, stockStatusFilter, sortBy, sortDirection]);
  
  // Clear all filters
  const clearFilters = () => {
    setSearchTerm('');
    setCategoryFilter('all');
    setStockStatusFilter('all');
    setSortBy('name');
    setSortDirection('asc');
  };

  // Memoize filtered and sorted products for performance
  const filteredProducts = useMemo(() => {
    let filtered = products;

    // Text search
    if (searchTerm) {
      filtered = filtered.filter(product =>
        product.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        product.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
        product.brand?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        product.category?.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }
    
    // Category filter
    if (categoryFilter !== 'all') {
      filtered = filtered.filter(product => product.category === categoryFilter);
    }
    
    // Stock status filter
    if (stockStatusFilter !== 'all') {
      filtered = filtered.filter(product => {
        const stock = product.current_stock || 0;
        const reorder = product.reorder_point || 0;
        const parMax = product.par_level_max || 0;
        
        switch (stockStatusFilter) {
          case 'in-stock':
            return stock > reorder;
          case 'low-stock':
            return stock > 0 && stock <= reorder;
          case 'out-of-stock':
            return stock === 0;
          case 'overstock':
            return parMax > 0 && stock > parMax;
          default:
            return true;
        }
      });
    }
    
    // Sorting
    filtered.sort((a, b) => {
      let comparison = 0;
      
      switch (sortBy) {
        case 'name':
          comparison = a.name.localeCompare(b.name);
          break;
        case 'stock':
          comparison = (a.current_stock || 0) - (b.current_stock || 0);
          break;
        case 'cost':
          comparison = (a.cost_per_unit || 0) - (b.cost_per_unit || 0);
          break;
        case 'inventoryCost': {
          const aCost = inventoryMetrics.productMetrics[a.id]?.inventoryCost || 0;
          const bCost = inventoryMetrics.productMetrics[b.id]?.inventoryCost || 0;
          comparison = aCost - bCost;
          break;
        }
        case 'inventoryValue': {
          const aValue = inventoryMetrics.productMetrics[a.id]?.inventoryValue || 0;
          const bValue = inventoryMetrics.productMetrics[b.id]?.inventoryValue || 0;
          comparison = aValue - bValue;
          break;
        }
        case 'category':
          comparison = (a.category || '').localeCompare(b.category || '');
          if (comparison === 0) {
            comparison = a.name.localeCompare(b.name);
          }
          break;
        case 'updated':
          comparison = new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime();
          break;
      }
      
      return sortDirection === 'asc' ? comparison : -comparison;
    });
    
    return filtered;
  }, [products, searchTerm, categoryFilter, stockStatusFilter, sortBy, sortDirection, inventoryMetrics]);

  const handleRestaurantSelect = (restaurant: UserRestaurant) => {
    setSelectedRestaurant(restaurant);
  };

  // ─── ScanSession helpers (must be before any early return — hooks rules) ──────

  /**
   * Builds a prefilled new-product shell from GTIN catalog data.
   * Called by ScanSessionView when a barcode resolves to a product NOT yet in inventory.
   * Never throws — returns a blank product on failure so the session can still open the form.
   */
  const resolveNewProduct = useCallback(async (gtin: string): Promise<Product> => {
    let result: Awaited<ReturnType<typeof productLookupService.lookupProduct>> | null = null;
    try {
      result = await productLookupService.lookupProduct(gtin, findProductByGtin);
    } catch {
      result = null;
    }
    return {
      id: '',
      restaurant_id: selectedRestaurant?.restaurant_id ?? '',
      gtin,
      sku: gtin,
      name: result?.product_name || 'New Product',
      description: null,
      brand: result?.brand || '',
      category: result?.category || '',
      size_value: result?.package_size_value || null,
      size_unit: result?.package_size_unit || null,
      package_qty: result?.package_qty || 1,
      uom_purchase: null,
      uom_recipe: null,
      cost_per_unit: null,
      current_stock: 0,
      par_level_min: 0,
      par_level_max: 0,
      reorder_point: 0,
      supplier_name: null,
      supplier_sku: null,
      barcode_data: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as Product;
  }, [selectedRestaurant, findProductByGtin]);

  /**
   * Pure mutation helper: adds `quantity` to `product.current_stock` via the audit trail.
   * Returns true on success. No dialog state side-effects.
   */
  const persistQuickAdd = useCallback(async (product: Product, quantity: number): Promise<boolean> => {
    if (!selectedRestaurant) return false;
    const currentStock = product.current_stock || 0;
    const ok = await updateProductStockWithAudit(
      selectedRestaurant.restaurant_id,
      product.id,
      currentStock + quantity,
      currentStock,
      product.cost_per_unit || 0,
      'adjustment',
      `Adjustment - Added ${quantity} via quick scan`,
      `quick_scan_${Date.now()}`,
    );
    if (ok) {
      // Fire-and-forget: do NOT await refetch so the camera can re-arm immediately.
      // React Query updates in the background while the next scan is already possible.
      void refetchProducts();
      toast({
        title: 'Inventory updated',
        description: `Added ${quantity.toFixed(2)} to ${product.name}`,
        duration: 800,
      });
    }
    return !!ok;
  }, [selectedRestaurant, updateProductStockWithAudit, refetchProducts, toast]);

  /**
   * Pure mutation helper: creates or updates `product` with the supplied field `updates`.
   * Returns true on success. No dialog state side-effects.
   */
  const persistProductUpsert = useCallback(
    async (product: Product, updates: Partial<Product>, quantityToAdd: number): Promise<boolean> => {
      if (!selectedRestaurant) return false;

      if (!product.id) {
        // Create new product
        const productData: CreateProductData = {
          restaurant_id: product.restaurant_id,
          gtin: product.gtin,
          sku: updates.sku || product.sku,
          name: updates.name || product.name,
          description: updates.description || product.description,
          brand: updates.brand || product.brand,
          category: updates.category || product.category,
          size_value: updates.size_value || product.size_value,
          size_unit: updates.size_unit || product.size_unit,
          package_qty: updates.package_qty || product.package_qty,
          uom_purchase: updates.uom_purchase || product.uom_purchase,
          uom_recipe: updates.uom_recipe || product.uom_recipe,
          image_url: updates.image_url ?? product.image_url ?? null,
          cost_per_unit: updates.cost_per_unit ?? product.cost_per_unit ?? null,
          current_stock: quantityToAdd,
          par_level_min: updates.par_level_min || product.par_level_min,
          par_level_max: updates.par_level_max || product.par_level_max,
          reorder_point: updates.reorder_point || product.reorder_point,
          supplier_name: updates.supplier_name || product.supplier_name,
          supplier_sku: updates.supplier_sku || product.supplier_sku,
          supplier_id: updates.supplier_id ?? product.supplier_id ?? null,
          barcode_data: product.barcode_data,
        };
        const created = await createProduct(productData);
        if (!created) return false;
        toast({
          title: 'Product created',
          description: `${created.name} added to inventory${quantityToAdd > 0 ? ` with ${quantityToAdd.toFixed(2)} units` : ''}`,
        });
        return true;
      }

      // Update existing product (selectedRestaurant already guarded at the top of this function)
      const currentStock = product.current_stock || 0;
      const finalStock = updates.current_stock ?? currentStock;
      const difference = finalStock - currentStock;
      try {
        const { error } = await supabase
          .from('products')
          .update({ ...updates, updated_at: new Date().toISOString() })
          .eq('id', product.id)
          .eq('restaurant_id', selectedRestaurant.restaurant_id);
        if (error) throw error;

        if (difference !== 0) {
          const reason = difference === quantityToAdd && quantityToAdd > 0
            ? 'Adjustment - Inventory addition'
            : difference >= 0
              ? 'Adjustment - Manual correction (count increase)'
              : 'Adjustment - Manual correction (count decrease)';
          await updateProductStockWithAudit(
            selectedRestaurant.restaurant_id,
            product.id,
            finalStock,
            currentStock,
            updates.cost_per_unit || product.cost_per_unit || 0,
            'adjustment',
            reason,
            `adjustment_${product.id}_${Date.now()}`,
          );
        }

        const diff = Math.round((finalStock - currentStock) * 100) / 100;
        if (diff !== 0) {
          toast({
            title: 'Inventory updated',
            description: `Adjustment: ${diff >= 0 ? '+' : ''}${diff.toFixed(2)} units. New total: ${finalStock.toFixed(2)}`,
            duration: 800,
          });
        } else {
          toast({ title: 'Product updated', description: 'Product information has been updated', duration: 800 });
        }

        refetchProducts();
        return true;
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'Could not save changes';
        toast({ title: 'Update failed', description: msg, variant: 'destructive' });
        return false;
      }
    },
    [selectedRestaurant, createProduct, updateProductStockWithAudit, refetchProducts, toast],
  );

  /** Session callback: throws on failure so ScanSessionView keeps the form open (M3). */
  const handleSessionAddQuantity = useCallback(async (product: Product, quantity: number) => {
    const ok = await persistQuickAdd(product, quantity);
    if (!ok) throw new Error('Save failed');
  }, [persistQuickAdd]);

  /** Session callback: throws on failure so ScanSessionView keeps the form open (M3). */
  const handleSessionUpdateProduct = useCallback(
    async (product: Product, updates: Partial<Product>, quantityToAdd: number) => {
      const ok = await persistProductUpsert(product, updates, quantityToAdd);
      if (!ok) throw new Error('Save failed');
    },
    [persistProductUpsert],
  );

  // ─── End ScanSession helpers ──────────────────────────────────────────────────

  if (!selectedRestaurant) {
    return (
      <div className="space-y-6">
        <div className="text-center">
          <h1 className="text-3xl font-bold mb-2">Inventory Management</h1>
          <p className="text-muted-foreground">
            Manage your restaurant's inventory and track stock levels
          </p>
        </div>
        <RestaurantSelector
          restaurants={restaurants}
          selectedRestaurant={selectedRestaurant}
          onSelectRestaurant={handleRestaurantSelect}
          loading={restaurantsLoading}
          canCreateRestaurant={canCreateRestaurant}
            createRestaurant={createRestaurant}
        />
      </div>
    );
  }

  const handleBarcodeScanned = async (gtin: string, format: string, aiData?: string) => {

    // Prevent scan spam while we are looking up / editing a newly-scanned product
    if (isLookingUp || showUpdateDialog || showQuickInventoryDialog) {
      return;
    }

    setLastScannedGtin(gtin);
    setLookupResult(null);

    // For manual entry with AI data, create product directly
    if (gtin === 'MANUAL_ENTRY' && aiData) {
      // Parse AI data to extract product information
      const lines = aiData.split('\n').filter(line => line.trim().length > 0);
      const productName = lines[0] || 'AI Detected Product';
      const brandMatch = lines.find(line => /brand|company|corp|inc|llc/i.test(line));
      const sizeMatch = lines.find(line => /\d+\s*(fl oz|oz|ml|gram|kg|lb)/i.test(line));
      
      const newProductData: Product = {
        id: '',
        restaurant_id: selectedRestaurant!.restaurant!.id,
        gtin: '',
        sku: `AI_${Date.now()}`,
        name: productName,
        description: lines.slice(1, 4).join(' • '),
        brand: brandMatch || '',
        category: '',
        size_value: null,
        size_unit: sizeMatch?.match(/fl oz|oz|ml|gram|kg|lb/i)?.[0] || null,
        package_qty: 1,
        uom_purchase: null,
        uom_recipe: null,
        cost_per_unit: null,
        current_stock: 0,
        par_level_min: 0,
        par_level_max: 0,
        reorder_point: 0,
        supplier_name: null,
        supplier_sku: null,
        barcode_data: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      setSelectedProduct(newProductData);
      setShowUpdateDialog(true);
      toast({
        title: "AI Product Detected",
        description: `${productName} - Add barcode and details`,
      });
      return;
    }
    
    // Check if product already exists in inventory (search by original barcode)
    const existingProduct = await findProductByGtin(gtin);
    
    if (existingProduct) {
      // Use quick inventory dialog for scanning existing products.
      // Reset the mode so a prior manual "Set total" choice never leaks into a scan.
      setScanMode('add');
      setQuickEntrySource('scan');
      setQuickInventoryProduct(existingProduct);
      setShowQuickInventoryDialog(true);
      return;
    }

    // Look up product information with enhanced catalog lookup
    setIsLookingUp(true);
    try {
      const result = await productLookupService.lookupProduct(gtin, findProductByGtin);
      
      // Create a new product object with lookup data for the update dialog
      const newProductData: Product = {
        id: '', // Will be generated on creation
        restaurant_id: selectedRestaurant!.restaurant!.id,
        gtin: gtin,
        sku: gtin,
        name: result?.product_name || 'New Product',
        description: null,
        brand: result?.brand || '',
        category: result?.category || '',
        size_value: result?.package_size_value || null,
        size_unit: result?.package_size_unit || null,
        package_qty: result?.package_qty || 1,
        uom_purchase: null,
        uom_recipe: null,
        cost_per_unit: null,
        current_stock: 0,
        par_level_min: 0,
        par_level_max: 0,
        reorder_point: 0,
        supplier_name: null,
        supplier_sku: null,
        barcode_data: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      setSelectedProduct(newProductData);
      setShowUpdateDialog(true);
      
      if (result) {
        toast({
          title: "Product identified",
          description: `${result.product_name} - Add details then scan again for quick entry`,
        });
      } else {
        toast({
          title: "New product scanned",
          description: "Add product details - scan again later for quick entry",
        });
      }
    } catch (error) {
      console.error('Product lookup error:', error);
      toast({
        title: "Lookup failed",
        description: "Failed to look up product information",
        variant: "destructive",
      });
    } finally {
      setIsLookingUp(false);
    }
  };

  const handleImageCaptured = async (imageBlob: Blob, imageUrl: string) => {
    setCapturedImage({ blob: imageBlob, url: imageUrl });
    setIsLookingUp(true);

    try {
      // Upload image to storage first
      const uploadedImageUrl = await uploadImageToStorage(imageBlob);
      
      // Enhanced flow: Grok OCR → Web Search → AI Enhancement

      // Step 1: Use Grok OCR to extract text
      const { supabase } = await import('@/integrations/supabase/client');
      
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d')!;
      const img = new Image();
      
      const grokOCRResult = await new Promise<GrokOcrResponse>((resolve, reject) => {
        img.onload = async () => {
          canvas.width = img.width;
          canvas.height = img.height;
          ctx.drawImage(img, 0, 0);
          
          const imageData = canvas.toDataURL('image/png');

          const response = await supabase.functions.invoke('grok-ocr', {
            body: { imageData }
          });
          
          if (response.error) {
            reject(new Error(response.error.message));
            return;
          }
          
          resolve(response.data);
        };
        
        img.onerror = () => reject(new Error('Failed to load image'));
        img.src = imageUrl;
      });
      
      // Use structured data from OCR if available
      const ocrData = grokOCRResult.structuredData;
      
      // Step 2: Use OCR text for web search to get additional structured data (optional enhancement)
      let enhancedData = null;
      const searchQuery = ocrData?.productName || grokOCRResult.text?.trim();
      
      if (searchQuery && !ocrData) {
        // Only do web search if we didn't get structured data from OCR
        const searchResponse = await supabase.functions.invoke('web-search', {
          body: { 
            query: `${searchQuery} product information nutrition ingredients`,
            maxResults: 5 
          }
        });
        
        if (!searchResponse.error && searchResponse.data?.results?.length > 0) {
          // Step 3: Use AI to enhance product data with search results
          // The web-search function returns { title, snippet, url }, with no content field, so searchText is empty.
          // It holds only the line breaks from the join.
          const enhanceResponse = await supabase.functions.invoke('enhance-product-ai', {
            body: {
              searchText: searchResponse.data.results.map((r: { content?: string }) => r.content).join('\n\n'),
              productName: searchQuery,
              brand: '',
              category: '',
              currentDescription: ''
            }
          });
          
          if (!enhanceResponse.error) {
            enhancedData = enhanceResponse.data;
          }
        }
      }
      
      // Parse size value and unit from OCR data
      let sizeValue = null;
      let sizeUnit = null;
      
      if (ocrData?.sizeValue && ocrData?.sizeUnit) {
        // The model can return a number. parseFloat also reads a number: it converts the number to a string first.
        sizeValue = parseFloat(ocrData.sizeValue as string);
        sizeUnit = ocrData.sizeUnit;
      } else if (enhancedData?.sizeValue) {
        sizeValue = enhancedData.sizeValue;
        sizeUnit = enhancedData.sizeUnit;
      }
      
      // Create product data with structured OCR information and image
      const newProductData: Product = {
        id: '', // Will be generated on creation
        restaurant_id: selectedRestaurant!.restaurant!.id,
        gtin: ocrData?.upcBarcode || enhancedData?.gtin || '',
        sku: ocrData?.upcBarcode || enhancedData?.gtin || Date.now().toString(),
        name: ocrData?.productName || enhancedData?.productName || grokOCRResult.text || 'New Product',
        description: ocrData?.ingredients || ocrData?.nutritionFacts || enhancedData?.description || null,
        brand: ocrData?.brand || enhancedData?.brand || '',
        category: enhancedData?.category || '',
        size_value: sizeValue,
        size_unit: sizeUnit,
        package_qty: enhancedData?.packageQty || 1,
        uom_purchase: sizeUnit || null,
        uom_recipe: null,
        cost_per_unit: null,
        current_stock: 0,
        par_level_min: 0,
        par_level_max: 0,
        reorder_point: 0,
        supplier_name: ocrData?.supplier || null,
        supplier_sku: ocrData?.batchLot || null,
        image_url: uploadedImageUrl, // Use the captured image
        barcode_data: ocrData?.upcBarcode || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      setSelectedProduct(newProductData);
      setShowUpdateDialog(true);
      
      const productDisplayName = ocrData?.productName || enhancedData?.productName || grokOCRResult.text;
      if (productDisplayName) {
        toast({
          title: "Product identified from image",
          description: `${ocrData?.brand ? ocrData.brand + ' ' : ''}${productDisplayName}${ocrData?.packageDescription ? ' - ' + ocrData.packageDescription : ''}`,
        });
      } else {
        toast({
          title: "Image captured",
          description: "Add product details - scan again later for quick entry",
        });
      }
    } catch (error) {
      console.error('Enhanced image analysis error:', error);
      toast({
        title: "Analysis failed", 
        description: "Failed to analyze image. You can still add the product manually.",
        variant: "destructive",
      });
      
      // Fallback: still allow manual entry with the image
      try {
        const uploadedImageUrl = await uploadImageToStorage(imageBlob);
        const fallbackProductData: Product = {
          id: '',
          restaurant_id: selectedRestaurant!.restaurant!.id,
          gtin: '',
          sku: Date.now().toString(),
          name: 'New Product',
          description: null,
          brand: '',
          category: '',
          size_value: null,
          size_unit: null,
          package_qty: 1,
          uom_purchase: null,
          uom_recipe: null,
          cost_per_unit: null,
          current_stock: 0,
          par_level_min: 0,
          par_level_max: 0,
          reorder_point: 0,
          supplier_name: null,
          supplier_sku: null,
          image_url: uploadedImageUrl,
          barcode_data: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        
        setSelectedProduct(fallbackProductData);
        setShowUpdateDialog(true);
      } catch (uploadError) {
        console.error('Image upload failed:', uploadError);
      }
    } finally {
      setIsLookingUp(false);
    }
  };

  const uploadImageToStorage = async (imageBlob: Blob): Promise<string> => {
    const { supabase } = await import('@/integrations/supabase/client');
    
    const fileExt = 'jpg';
    const fileName = `${Math.random().toString(36).substring(2)}.${fileExt}`;
    const filePath = `${selectedRestaurant?.restaurant_id}/${fileName}`;

    const { error: uploadError } = await uploadBlobBytes(supabase.storage.from('product-images'), filePath, imageBlob);

    if (uploadError) {
      console.error(describeStorageError(uploadError).logLine);
      throw uploadError;
    }

    const { data } = supabase.storage
      .from('product-images')
      .getPublicUrl(filePath);

    return data.publicUrl;
  };

  const handleCreateProduct = async (productData: CreateProductData) => {
    const newProduct = await createProduct(productData);
    if (newProduct) {
      setLookupResult(null);
      setLastScannedGtin('');
      setCapturedImage(null);
      
      // Check if we came from the recipe dialog
      const recipeStateJson = sessionStorage.getItem('recipeFormState');
      if (recipeStateJson) {
        try {
          const recipeState = JSON.parse(recipeStateJson);
          sessionStorage.removeItem('recipeFormState');
          
          // Navigate back to recipes with the new product ID
          navigate(`/recipes?newProductId=${newProduct.id}&returnToRecipe=true`);
          
          toast({
            title: "Product created",
            description: "Returning to recipe editor with your new product",
          });
        } catch (error) {
          console.error('Error parsing recipe state:', error);
        }
      }
    }
  };

  const handleAddToInventory = (productData: CreateProductData) => {
    handleCreateProduct(productData);
  };

  const handleCreateManually = () => {
    // Create a new product object for manual entry (same flow as barcode scanner)
    const newProductData: Product = {
      id: '', // Will be generated on creation
      restaurant_id: selectedRestaurant!.restaurant!.id,
      gtin: lastScannedGtin || lookupResult?.gtin || '',
      sku: '', // User will fill this in
      name: lookupResult?.product_name || '',
      description: null,
      brand: lookupResult?.brand || '',
      category: lookupResult?.category || '',
      size_value: null,
      size_unit: null,
      package_qty: 1,
      uom_purchase: null,
      uom_recipe: null,
      cost_per_unit: null,
      current_stock: 0,
      par_level_min: 0,
      par_level_max: 0,
      reorder_point: 0,
      supplier_name: null,
      supplier_sku: null,
      barcode_data: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    setSelectedProduct(newProductData);
    setShowUpdateDialog(true);
  };

  const handleUpdateProduct = async (updates: Partial<Product>, quantityToAdd: number) => {
    if (!selectedProduct) return;
    
    // Check if this is a new product (no ID) or existing product
    if (!selectedProduct.id) {
      // Create new product
      const productData: CreateProductData = {
        restaurant_id: selectedProduct.restaurant_id,
        gtin: selectedProduct.gtin,
        sku: updates.sku || selectedProduct.sku, // FIX: Use updates.sku first
        name: updates.name || selectedProduct.name,
        description: updates.description || selectedProduct.description,
        brand: updates.brand || selectedProduct.brand,
        category: updates.category || selectedProduct.category,
        size_value: updates.size_value || selectedProduct.size_value, // FIX: Use updates.size_value first
        size_unit: updates.size_unit || selectedProduct.size_unit,
        package_qty: updates.package_qty || selectedProduct.package_qty, // FIX: Use updates.package_qty first
        uom_purchase: updates.uom_purchase || selectedProduct.uom_purchase,
        uom_recipe: updates.uom_recipe || selectedProduct.uom_recipe, // FIX: Use updates.uom_recipe first
        image_url: updates.image_url ?? selectedProduct.image_url ?? null,
        cost_per_unit: updates.cost_per_unit ?? selectedProduct.cost_per_unit ?? null,
        current_stock: quantityToAdd, // Set initial stock to the quantity being added
        par_level_min: updates.par_level_min || selectedProduct.par_level_min, // FIX: Use updates.par_level_min first
        par_level_max: updates.par_level_max || selectedProduct.par_level_max, // FIX: Use updates.par_level_max first
        reorder_point: updates.reorder_point || selectedProduct.reorder_point, // FIX: Use updates.reorder_point first
        supplier_name: updates.supplier_name || selectedProduct.supplier_name,
        supplier_sku: updates.supplier_sku || selectedProduct.supplier_sku, // FIX: Use updates.supplier_sku first
        supplier_id: updates.supplier_id ?? selectedProduct.supplier_id ?? null,
        barcode_data: selectedProduct.barcode_data,
      };

      const newProduct = await createProduct(productData);
      if (newProduct) {
        // Audit log is already created by createProduct hook via logAdjustment
        // No need for duplicate logging here
      toast({
        title: "Product created",
        description: `${newProduct.name} added to inventory${quantityToAdd > 0 ? ` with ${quantityToAdd.toFixed(2)} units` : ''}`,
      });
        setShowUpdateDialog(false);
        setSelectedProduct(null);
      }
    } else {
      // Update existing product with proper audit trail
      const currentStock = selectedProduct.current_stock || 0;
      const finalStock = updates.current_stock ?? currentStock; // Use nullish coalescing to preserve 0 values
      const difference = finalStock - currentStock;
      
      try {
        // First update the product in database
        const { error } = await supabase
          .from('products')
          .update({
            ...updates,
            updated_at: new Date().toISOString()
          })
          .eq('id', selectedProduct.id);
        
        if (error) throw error;
        
        // Then create audit trail if there's a stock change
        if (difference !== 0) {
          // All manual inventory updates should be adjustments
          // Only receipt uploads should create purchases
          const transactionType: 'adjustment' | 'waste' = 'adjustment';
          let reason: string;
          
          if (difference === quantityToAdd && quantityToAdd > 0) {
            // This is an additive adjustment
            reason = 'Adjustment - Inventory addition';
          } else {
            // This is an adjustment (exact count was set)
            reason = difference >= 0 
              ? 'Adjustment - Manual correction (count increase)'
              : 'Adjustment - Manual correction (count decrease)';
          }
          
          await updateProductStockWithAudit(
            selectedRestaurant!.restaurant_id!,
            selectedProduct.id,
            finalStock,
            currentStock,
            updates.cost_per_unit || selectedProduct.cost_per_unit || 0,
            transactionType,
            reason,
            `${transactionType}_${selectedProduct.id}_${Date.now()}`
          );
        }
        
        // Show success message
        const quantityDifference = Math.round((finalStock - currentStock) * 100) / 100;
        if (quantityDifference !== 0) {
          toast({
            title: "Inventory updated",
            description: `Adjustment: ${quantityDifference >= 0 ? '+' : ''}${quantityDifference.toFixed(2)} units. New total: ${finalStock.toFixed(2)}`,
            duration: 800,
          });
        } else {
          toast({
            title: "Product updated", 
            description: "Product information has been updated",
            duration: 800,
          });
        }
        
      } catch (error: unknown) {
        console.error('Error updating product:', error);
        toast({
          title: "Error updating product",
          description: (error as Error).message,
          variant: "destructive",
        });
        return;
      }
      
        // Refresh products to ensure UI is in sync
        refetchProducts();
        
        setShowUpdateDialog(false);
        setSelectedProduct(null);
    }
  };

  const handleEnhanceProduct = async (product: Product) => {
    return await ProductEnhancementService.enhanceProduct(product);
  };

  const handleQuickInventorySave = async (quantity: number) => {
    if (!quickInventoryProduct || !selectedRestaurant) return;

    const currentStock = quickInventoryProduct.current_stock || 0;
    const costPerUnit = quickInventoryProduct.cost_per_unit || 0;

    let finalStock: number;
    // All quick inventory updates (scan or manual count) should be adjustments
    // Only receipt uploads should create purchases
    const transactionType = 'adjustment' as const;

    if (scanMode === 'add') {
      // Add mode: add to existing stock
      finalStock = currentStock + quantity;
    } else {
      // Reconcile mode: set total stock to the entered quantity
      finalStock = quantity;
    }

    const { reason, reference } = buildQuickInventoryAudit(
      quickEntrySource,
      scanMode,
      quantity,
      Date.now(),
    );

    const success = await updateProductStockWithAudit(
      selectedRestaurant.restaurant_id,
      quickInventoryProduct.id,
      finalStock,
      currentStock,
      costPerUnit,
      transactionType,
      reason,
      reference
    );
    
    if (success) {
      await refetchProducts();
      toast({
        title: "Inventory updated",
        description: scanMode === 'add' 
          ? `Added ${quantity.toFixed(2)} to ${quickInventoryProduct.name}`
          : `Set ${quickInventoryProduct.name} to ${quantity.toFixed(2)}`,
        duration: 800,
      });
    }
  };

  const handleDeleteProduct = (product: Product) => {
    setProductToDelete(product);
    setShowDeleteDialog(true);
  };

  const handleConfirmDelete = async () => {
    if (!productToDelete) return;
    
    const success = await deleteProduct(productToDelete.id);
    if (success) {
      setShowDeleteDialog(false);
      setProductToDelete(null);
    }
  };

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-4">Access Denied</h2>
          <p className="text-muted-foreground mb-4">Please sign in to access inventory management.</p>
          <Button onClick={() => navigate('/auth')}>Sign In</Button>
        </div>
      </div>
    );
  }

  if (!selectedRestaurant) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-4">No Restaurant Selected</h2>
          <p className="text-muted-foreground mb-4">Please select a restaurant to manage inventory.</p>
          <Button onClick={() => navigate('/')}>Go to Dashboard</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Enhanced Header */}
      <div className="w-full px-4 md:px-6 py-4">
        <div className="flex items-center justify-between mb-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate('/')}
            className="p-2 md:px-3 hover:bg-primary/10 transition-all duration-300"
            aria-label="Return to dashboard"
          >
            <ArrowLeft className="h-4 w-4 md:mr-2" />
            <span className="hidden md:inline">Dashboard</span>
          </Button>
          <div className="flex gap-2">
            <Button 
              variant="outline" 
              size="sm"
              onClick={() => navigate('/receipt-import')}
              aria-label="Upload receipt for inventory"
            >
              <Package className="h-4 w-4 md:mr-2" />
              <span className="hidden md:inline">Upload Receipt</span>
            </Button>
            <Button 
              onClick={handleCreateManually} 
              size="sm"
              aria-label="Add new product manually"
            >
              <Plus className="h-4 w-4 md:mr-2" />
              <span className="hidden sm:inline">Add Product</span>
            </Button>
          </div>
        </div>
        
        <PageHeader
          icon={Package}
          iconVariant="emerald"
          title="Inventory Management"
          restaurantName={selectedRestaurant?.restaurant?.name}
        />
      </div>

      <div className="w-full px-4 md:px-6 py-4 md:py-6">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="grid w-full grid-cols-2 md:grid-cols-5 h-auto" role="tablist">
            <TabsTrigger value="products" className="flex-col py-2 px-1" aria-label={`Products tab, ${products.length} items`}>
              <span className="text-xs md:text-sm">Products</span>
              <span className="text-xs">({products.length})</span>
            </TabsTrigger>
            <TabsTrigger value="scanner" className="flex-col py-2 px-1" aria-label="Scanner tab">
              <span className="text-xs md:text-sm">Scanner</span>
              <span className="text-lg" aria-hidden="true">{currentMode === 'scanner' ? '📱' : '📸'}</span>
            </TabsTrigger>
            <TabsTrigger value="low-stock" className="flex-col py-2 px-1" aria-label={`Low stock tab${lowStockProducts.length > 0 ? `, ${lowStockProducts.length} alerts` : ''}`}>
              <span className="text-xs md:text-sm">Low Stock</span>
              {lowStockProducts.length > 0 && (
                <Badge variant="destructive" className="text-xs h-4 px-1">
                  {lowStockProducts.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="reconciliation" className="flex-col py-2 px-1" aria-label={`Reconciliation tab${activeSession ? ', session active' : ''}`}>
              <span className="text-xs md:text-sm">Reconcile</span>
              {activeSession && (
                <Badge className="text-xs h-4 px-1 bg-blue-500">Active</Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="categories" className="flex-col py-2 px-1" aria-label="Settings tab">
              <span className="text-xs md:text-sm">Settings</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="scanner" className="mt-4 md:mt-6">
            <div className="space-y-4 md:space-y-6">
              {/* Scanner Type Selection */}
              <Card className="border-2 border-transparent bg-gradient-to-br from-background via-background to-secondary/5">
                <CardContent className="pt-4">
                  <div className="grid grid-cols-3 gap-3">
                    <button
                      onClick={() => setScannerType('camera')}
                      className={cn(
                        'group relative overflow-hidden rounded-xl p-4 transition-all duration-300',
                        'border-2 hover:scale-[1.02] hover:shadow-lg',
                        scannerType === 'camera'
                          ? 'border-purple-500 bg-gradient-to-br from-purple-500/20 to-blue-500/20 shadow-lg shadow-purple-500/20'
                          : 'border-border bg-card hover:border-purple-500/50'
                      )}
                    >
                      <div className="flex flex-col items-center gap-2">
                        <div className={cn(
                          'rounded-lg p-2 transition-all duration-300',
                          scannerType === 'camera'
                            ? 'bg-gradient-to-br from-purple-500 to-blue-500 shadow-lg shadow-purple-500/30'
                            : 'bg-muted group-hover:bg-gradient-to-br group-hover:from-purple-500/20 group-hover:to-blue-500/20'
                        )}>
                          <Camera className={cn('h-5 w-5 transition-colors', scannerType === 'camera' ? 'text-white' : 'text-foreground')} />
                        </div>
                        <span className={cn(
                          'text-sm font-medium transition-colors',
                          scannerType === 'camera' ? 'text-purple-700 dark:text-purple-300' : 'text-muted-foreground'
                        )}>
                          Camera Scanner
                        </span>
                        <span className="text-xs text-muted-foreground">Continuous scan</span>
                      </div>
                    </button>
                    <button
                      onClick={() => setScannerType('ai-ocr')}
                      className={cn(
                        'group relative overflow-hidden rounded-xl p-4 transition-all duration-300',
                        'border-2 hover:scale-[1.02] hover:shadow-lg',
                        scannerType === 'ai-ocr'
                          ? 'border-amber-500 bg-gradient-to-br from-amber-500/20 to-orange-500/20 shadow-lg shadow-amber-500/20'
                          : 'border-border bg-card hover:border-amber-500/50'
                      )}
                    >
                      <div className="flex flex-col items-center gap-2">
                        <div className={cn(
                          'rounded-lg p-2 transition-all duration-300',
                          scannerType === 'ai-ocr'
                            ? 'bg-gradient-to-br from-amber-500 to-orange-500 shadow-lg shadow-amber-500/30'
                            : 'bg-muted group-hover:bg-gradient-to-br group-hover:from-amber-500/20 group-hover:to-orange-500/20'
                        )}>
                          <Zap className={cn('h-5 w-5 transition-colors', scannerType === 'ai-ocr' ? 'text-white' : 'text-foreground')} />
                        </div>
                        <span className={cn(
                          'text-sm font-medium transition-colors',
                          scannerType === 'ai-ocr' ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'
                        )}>
                          AI OCR Scanner
                        </span>
                        <span className="text-xs text-muted-foreground">Photo analysis</span>
                      </div>
                    </button>
                    <button
                      onClick={() => setScannerType('keyboard')}
                      className={cn(
                        'group relative overflow-hidden rounded-xl p-4 transition-all duration-300',
                        'border-2 hover:scale-[1.02] hover:shadow-lg',
                        scannerType === 'keyboard'
                          ? 'border-green-500 bg-gradient-to-br from-green-500/20 to-emerald-500/20 shadow-lg shadow-green-500/20'
                          : 'border-border bg-card hover:border-green-500/50'
                      )}
                    >
                      <div className="flex flex-col items-center gap-2">
                        <div className={cn(
                          'rounded-lg p-2 transition-all duration-300',
                          scannerType === 'keyboard'
                            ? 'bg-gradient-to-br from-green-500 to-emerald-500 shadow-lg shadow-green-500/30'
                            : 'bg-muted group-hover:bg-gradient-to-br group-hover:from-green-500/20 group-hover:to-emerald-500/20'
                        )}>
                          <Keyboard className={cn('h-5 w-5 transition-colors', scannerType === 'keyboard' ? 'text-white' : 'text-foreground')} />
                        </div>
                        <span className={cn(
                          'text-sm font-medium transition-colors',
                          scannerType === 'keyboard' ? 'text-green-700 dark:text-green-300' : 'text-muted-foreground'
                        )}>
                          Keyboard Scanner
                        </span>
                        <span className="text-xs text-muted-foreground">Laser/HID barcode</span>
                      </div>
                    </button>
                  </div>
                </CardContent>
              </Card>

              <div className="space-y-6 lg:grid lg:grid-cols-2 lg:gap-8 lg:space-y-0">
                <div>
                  {scannerType === 'camera' ? (
                    <ScanSessionView
                      key={scanSessionKey}
                      restaurantId={selectedRestaurant?.restaurant_id ?? null}
                      findProductByGtin={findProductByGtin}
                      resolveNewProduct={resolveNewProduct}
                      onAddQuantity={handleSessionAddQuantity}
                      onUpdateProduct={handleSessionUpdateProduct}
                      onEnhance={handleEnhanceProduct}
                      onExit={() => setScanSessionKey((k) => k + 1)}
                    />
                  ) : scannerType === 'ai-ocr' ? (
                    <OCRBarcodeScanner
                      onScan={handleBarcodeScanned}
                      onError={(error) => toast({
                        title: "OCR Error",
                        description: error,
                        variant: "destructive",
                      })}
                    />
                  ) : (
                    <KeyboardBarcodeScanner
                      onScan={handleBarcodeScanned}
                      autoStart={true}
                    />
                  )}
                </div>
                <div className="lg:block">
                  <Card className="hidden md:block">
                    <CardHeader>
                      <CardTitle>How to Scan</CardTitle>
                      <CardDescription>
                        Tips for best scanning results
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {scannerType === 'camera' ? (
                        <>
                          <div className="space-y-2">
                            <h4 className="font-medium">Scanning Methods:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• 📷 <strong>Camera:</strong> Traditional barcode scanning</li>
                              <li>• 📱 <strong>Bluetooth:</strong> Pair with professional scanners</li>
                            </ul>
                          </div>
                          <div className="space-y-2">
                            <h4 className="font-medium">Supported Barcodes:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• UPC-A & UPC-E (12 digits)</li>
                              <li>• EAN-13 & EAN-8</li>
                              <li>• Code 128</li>
                              <li>• QR Codes</li>
                              <li>• Data Matrix</li>
                            </ul>
                          </div>
                          <div className="space-y-2">
                            <h4 className="font-medium">Camera Scanning Tips:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Hold the barcode steady within the frame</li>
                              <li>• Ensure good lighting</li>
                              <li>• Keep the barcode flat and un-wrinkled</li>
                              <li>• Try different distances if scanning fails</li>
                            </ul>
                          </div>
                          <div className="space-y-2">
                            <h4 className="font-medium">Bluetooth Scanner Setup:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Make sure your scanner is in pairing mode</li>
                              <li>• Use Chrome, Edge, or compatible browser</li>
                              <li>• Keep scanner close to your device</li>
                              <li>• Check scanner battery level</li>
                            </ul>
                          </div>
                        </>
                      ) : scannerType === 'ai-ocr' ? (
                        <>
                          <div className="space-y-2">
                            <h4 className="font-medium">AI OCR Scanner:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Capture photo of barcode</li>
                              <li>• AI detects and extracts barcode</li>
                              <li>• Works with damaged or unclear barcodes</li>
                              <li>• Useful backup when camera scan fails</li>
                            </ul>
                          </div>
                          <div className="space-y-2">
                            <h4 className="font-medium">Photo Tips:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Ensure good lighting</li>
                              <li>• Center barcode in frame</li>
                              <li>• Hold camera steady</li>
                              <li>• Keep barcode flat and visible</li>
                            </ul>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="space-y-2">
                            <h4 className="font-medium">Keyboard Scanner:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Connect USB laser barcode scanner</li>
                              <li>• Scanner acts as keyboard input</li>
                              <li>• Fastest scanning method</li>
                              <li>• Best for high-volume counting</li>
                            </ul>
                          </div>
                          <div className="space-y-2">
                            <h4 className="font-medium">Setup:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Click "Start Scanner" button below</li>
                              <li>• Hidden input will capture keystrokes</li>
                              <li>• Scan any barcode with your laser scanner</li>
                              <li>• Barcode will be detected automatically</li>
                            </ul>
                          </div>
                          <div className="space-y-2">
                            <h4 className="font-medium">Troubleshooting:</h4>
                            <ul className="text-sm text-muted-foreground space-y-1">
                              <li>• Make sure scanner is plugged in</li>
                              <li>• Scanner should emit beep when scanning</li>
                              <li>• If not detecting, click on the scanner area</li>
                              <li>• Check scanner is in USB HID keyboard mode</li>
                            </ul>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </div>
              
              {(isLookingUp && scannerType === 'camera') && (
                <div className="flex justify-center">
                  <Card className="w-full max-w-md">
                    <CardContent className="py-8 text-center">
                      <div className="space-y-3" role="status" aria-live="polite">
                        <Skeleton className="h-8 w-8 rounded-full mx-auto" />
                        <Skeleton className="h-4 w-48 mx-auto" />
                      </div>
                      <p className="text-muted-foreground mt-4">Looking up product...</p>
                    </CardContent>
                  </Card>
                </div>
              )}
              
              {(isLookingUp && currentMode === 'image') && (
                <div className="flex justify-center">
                  <Card className="w-full max-w-md">
                    <CardContent className="py-8 text-center">
                      <div className="space-y-3" role="status" aria-live="polite">
                        <Skeleton className="h-8 w-8 rounded-full mx-auto" />
                        <Skeleton className="h-4 w-48 mx-auto" />
                      </div>
                      <p className="text-muted-foreground mt-4">Analyzing image...</p>
                    </CardContent>
                  </Card>
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="products" className="mt-6">
            <div className="space-y-6">
              {/* Inventory Summary Cards with Gradients */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card className="border-2 border-transparent bg-gradient-to-br from-orange-500/10 via-background to-orange-600/5 hover:shadow-lg transition-all duration-300 hover:scale-[1.01]">
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-3">
                      <MetricIcon icon={Package} variant="amber" />
                      <div>
                        <CardTitle className="text-lg bg-gradient-to-r from-orange-600 to-orange-700 bg-clip-text text-transparent">
                          Total Inventory Cost
                        </CardTitle>
                        <CardDescription>Total value of all stock at cost price</CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {inventoryMetrics.loading ? (
                      <div className="space-y-2">
                        <Skeleton className="h-10 w-32" />
                      </div>
                    ) : (
                      <div className="text-3xl font-bold bg-gradient-to-r from-orange-600 to-orange-700 bg-clip-text text-transparent">
                        ${inventoryMetrics.totalInventoryCost.toFixed(2)}
                      </div>
                    )}
                  </CardContent>
                </Card>
                <Card className="border-2 border-transparent bg-gradient-to-br from-emerald-500/10 via-background to-green-600/5 hover:shadow-lg transition-all duration-300 hover:scale-[1.01]">
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-3">
                      <MetricIcon icon={Package} variant="emerald" />
                      <div>
                        <CardTitle className="text-lg bg-gradient-to-r from-emerald-600 to-green-700 bg-clip-text text-transparent">
                          Total Inventory Value
                        </CardTitle>
                        <CardDescription>Potential revenue from all stock</CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {inventoryMetrics.loading ? (
                      <div className="space-y-2">
                        <Skeleton className="h-10 w-32" />
                        <Skeleton className="h-4 w-48" />
                        <Skeleton className="h-4 w-48" />
                      </div>
                    ) : (
                      <>
                        <div className="text-3xl font-bold bg-gradient-to-r from-emerald-600 to-green-700 bg-clip-text text-transparent">
                          ${inventoryMetrics.totalInventoryValue.toFixed(2)}
                        </div>
                        <div className="mt-3 space-y-1 text-sm text-muted-foreground">
                          <div className="flex justify-between">
                            <span>Recipe-based:</span>
                            <span className="font-medium">{inventoryMetrics.calculationSummary.recipeBasedCount} products</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Estimated:</span>
                            <span className="font-medium">{inventoryMetrics.calculationSummary.estimatedCount} products</span>
                          </div>
                          {inventoryMetrics.calculationSummary.mixedCount > 0 && (
                            <div className="flex justify-between">
                              <span>Mixed:</span>
                              <span className="font-medium">{inventoryMetrics.calculationSummary.mixedCount} products</span>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Filters & Sorting Card */}
              <Card>
                <CardHeader className="pb-4">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-lg">Filters & Sorting</CardTitle>
                    <div className="flex items-center gap-2">
                      {activeFiltersCount > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={clearFilters}
                          className="h-8 px-2 text-xs"
                        >
                          <X className="h-3 w-3 mr-1" />
                          Clear {activeFiltersCount} filter{activeFiltersCount > 1 ? 's' : ''}
                        </Button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" disabled={isExporting || filteredProducts.length === 0}>
                            {isExporting ? (
                              <>
                                <Download className="mr-2 h-4 w-4 animate-pulse" />
                                Exporting...
                              </>
                            ) : (
                              <>
                                <Download className="mr-2 h-4 w-4" />
                                Export
                              </>
                            )}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="bg-background z-50">
                          <DropdownMenuItem 
                            onClick={async () => {
                              setIsExporting(true);
                              try {
                                const csvData = filteredProducts.map(p => ({
                                  Name: p.name,
                                  SKU: p.sku,
                                  Brand: p.brand || '',
                                  Category: p.category || '',
                                  'Current Stock': p.current_stock || 0,
                                  'Unit Cost': p.cost_per_unit ? `$${p.cost_per_unit.toFixed(2)}` : '',
                                  'Inventory Cost': inventoryMetrics.productMetrics[p.id]?.inventoryCost.toFixed(2) || '0.00',
                                  'Inventory Value': inventoryMetrics.productMetrics[p.id]?.inventoryValue.toFixed(2) || '0.00',
                                  Status: (p.current_stock || 0) === 0 ? 'Out of Stock' : 
                                          (p.current_stock || 0) <= (p.reorder_point || 0) ? 'Low Stock' : 
                                          (p.par_level_max && (p.current_stock || 0) > p.par_level_max) ? 'Overstock' : 'In Stock'
                                }));
                                
                                exportToCSV({
                                  data: csvData,
                                  filename: generateCSVFilename('inventory_products'),
                                });
                                
                                toast({
                                  title: "Export Complete",
                                  description: `Exported ${filteredProducts.length} products to CSV`,
                                });
                              } catch (error) {
                                if (import.meta?.env?.DEV) console.error("Error exporting CSV:", error);
                                toast({
                                  title: "Export Failed",
                                  description: "Failed to export products",
                                  variant: "destructive",
                                });
                              } finally {
                                setIsExporting(false);
                              }
                            }}
                            className="cursor-pointer"
                            disabled={isExporting}
                          >
                            <FileSpreadsheet className="mr-2 h-4 w-4" />
                            Export as CSV
                          </DropdownMenuItem>
                          <DropdownMenuItem 
                            onClick={async () => {
                              setIsExporting(true);
                              try {
                                const columns = ["Name", "SKU", "Category", "Stock", "Unit Cost", "Inventory Cost", "Status"];
                                const rows = filteredProducts.map(p => [
                                  p.name,
                                  p.sku,
                                  p.category || '',
                                  `${(p.current_stock || 0).toFixed(2)} ${p.uom_purchase || 'units'}`,
                                  p.cost_per_unit ? `$${p.cost_per_unit.toFixed(2)}` : '',
                                  `$${(inventoryMetrics.productMetrics[p.id]?.inventoryCost || 0).toFixed(2)}`,
                                  (p.current_stock || 0) === 0 ? 'Out of Stock' : 
                                  (p.current_stock || 0) <= (p.reorder_point || 0) ? 'Low Stock' : 
                                  (p.par_level_max && (p.current_stock || 0) > p.par_level_max) ? 'Overstock' : 'In Stock'
                                ]);
                                
                                generateTablePDF({
                                  title: "Inventory Products Report",
                                  restaurantName: selectedRestaurant?.restaurant.name || "",
                                  columns,
                                  rows,
                                  filename: generateCSVFilename('inventory_products').replace('.csv', '.pdf'),
                                });
                                
                                toast({
                                  title: "Export Complete",
                                  description: `Exported ${filteredProducts.length} products to PDF`,
                                });
                              } catch (error) {
                                if (import.meta?.env?.DEV) console.error("Error exporting PDF:", error);
                                toast({
                                  title: "Export Failed",
                                  description: "Failed to export products",
                                  variant: "destructive",
                                });
                              } finally {
                                setIsExporting(false);
                              }
                            }}
                            className="cursor-pointer"
                            disabled={isExporting}
                          >
                            <FileText className="mr-2 h-4 w-4" />
                            Export as PDF
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
                    {/* Search */}
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Search</label>
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          placeholder="Name, SKU, brand..."
                          value={searchTerm}
                          onChange={(e) => setSearchTerm(e.target.value)}
                          className="pl-10"
                          aria-label="Search products by name, SKU, brand, or category"
                        />
                      </div>
                    </div>
                    
                    {/* Category Filter */}
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Category</label>
                      <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                        <SelectTrigger aria-label="Filter by category">
                          <SelectValue placeholder="All Categories" />
                        </SelectTrigger>
                        <SelectContent className="bg-background z-50">
                          <SelectItem value="all">📁 All Categories</SelectItem>
                          {categories.filter(c => c !== 'all').map(category => (
                            <SelectItem key={category} value={category}>
                              {category}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    
                    {/* Stock Status Filter */}
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Stock Status</label>
                      <Select value={stockStatusFilter} onValueChange={setStockStatusFilter}>
                        <SelectTrigger aria-label="Filter by stock status">
                          <SelectValue placeholder="All Products" />
                        </SelectTrigger>
                        <SelectContent className="bg-background z-50">
                          <SelectItem value="all">⚪ All Products</SelectItem>
                          <SelectItem value="in-stock">🟢 In Stock</SelectItem>
                          <SelectItem value="low-stock">🟡 Low Stock</SelectItem>
                          <SelectItem value="out-of-stock">🔴 Out of Stock</SelectItem>
                          <SelectItem value="overstock">🔵 Overstock</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    
                    {/* Sort By */}
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Sort By</label>
                      <Select value={sortBy} onValueChange={(value: typeof sortBy) => setSortBy(value)}>
                        <SelectTrigger aria-label="Sort products by">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="bg-background z-50">
                          <SelectItem value="name">📝 Name (A-Z)</SelectItem>
                          <SelectItem value="stock">📦 Stock Level</SelectItem>
                          <SelectItem value="cost">💰 Unit Cost</SelectItem>
                          <SelectItem value="inventoryCost">🏷️ Inventory Cost</SelectItem>
                          <SelectItem value="inventoryValue">💎 Inventory Value</SelectItem>
                          <SelectItem value="category">📊 Category</SelectItem>
                          <SelectItem value="updated">📅 Last Updated</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    
                    {/* Sort Direction */}
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Direction</label>
                      <Button
                        variant="outline"
                        onClick={() => setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc')}
                        className="w-full transition-all hover:scale-105 duration-200"
                        aria-label={sortDirection === 'asc' ? 'Ascending order' : 'Descending order'}
                        title={sortDirection === 'asc' ? 'Ascending order' : 'Descending order'}
                      >
                        <ArrowUpDown 
                          className={cn(
                            "h-4 w-4 mr-2 transition-transform duration-200",
                            sortDirection === 'desc' && "rotate-180"
                          )} 
                        />
                        {sortDirection === 'asc' ? 'Ascending' : 'Descending'}
                      </Button>
                    </div>
                  </div>
                  
                  {/* Results Count */}
                  <div className="mt-4 text-sm text-muted-foreground" role="status" aria-live="polite">
                    Showing {filteredProducts.length} of {products.length} products
                  </div>
                </CardContent>
              </Card>

              {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" role="status" aria-live="polite">
                  {[...Array(6)].map((_, i) => (
                    <Card key={i}>
                      <CardHeader>
                        <Skeleton className="h-6 w-3/4 mb-2" />
                        <Skeleton className="h-4 w-1/2" />
                      </CardHeader>
                      <CardContent className="space-y-2">
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-2/3" />
                      </CardContent>
                    </Card>
                  ))}
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="text-center py-8">
                  <Package className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                  <p className="text-muted-foreground">
                    {activeFiltersCount > 0 
                      ? 'No products found matching your filters.' 
                      : searchTerm 
                      ? 'No products found matching your search.' 
                      : 'No products in inventory yet.'}
                  </p>
                  {activeFiltersCount > 0 ? (
                    <Button 
                      className="mt-4" 
                      variant="outline"
                      onClick={clearFilters}
                    >
                      Clear Filters
                    </Button>
                  ) : (
                    <Button 
                      className="mt-4" 
                      onClick={handleCreateManually}
                    >
                      Add Your First Product
                    </Button>
                  )}
                </div>
              ) : (
                <VirtualizedProductGrid
                  products={filteredProducts}
                  inventoryMetrics={inventoryMetrics}
                  recipesByProduct={recipesByProduct}
                  canDeleteProducts={canDeleteProducts}
                  onEditProduct={(product) => {
                    setSelectedProduct(product);
                    setShowUpdateDialog(true);
                  }}
                  onCountProduct={(product) => {
                    setScanMode('add');
                    setQuickEntrySource('manual');
                    setQuickInventoryProduct(product);
                    setShowQuickInventoryDialog(true);
                  }}
                  onWasteProduct={(product) => {
                    setWasteProduct(product);
                    setShowWasteDialog(true);
                  }}
                  onTransferProduct={(product) => {
                    setTransferProduct(product);
                    setShowTransferDialog(true);
                  }}
                  onDeleteProduct={handleDeleteProduct}
                />
              )}
            </div>
          </TabsContent>

          <TabsContent value="low-stock" className="mt-6">
            <div className="space-y-6">
                <Card className="border-2 border-transparent bg-gradient-to-br from-red-500/10 via-background to-orange-500/5">
                <CardContent className="py-6">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <MetricIcon icon={AlertTriangle} variant="red" />
                      <div>
                        <h2 className="text-xl font-bold bg-gradient-to-r from-red-600 to-orange-600 bg-clip-text text-transparent">
                          Low Stock Alert
                        </h2>
                        <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                          {lowStockProducts.length} {lowStockProducts.length === 1 ? 'item needs' : 'items need'} attention
                        </p>
                      </div>
                    </div>
                    {lowStockProducts.length > 0 && (
                      <Button 
                        variant="outline" 
                        size="sm" 
                        onClick={exportLowStockCSV}
                        className="border-red-500/30 text-red-600 hover:bg-red-500/10 hover:border-red-500 transition-all duration-300"
                        aria-label="Export low stock list to CSV"
                      >
                        <Download className="h-4 w-4 mr-2" />
                        Export List
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>

              {lowStockProducts.length === 0 ? (
                <Card>
                  <CardContent className="py-8 text-center">
                    <Package className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                    <p className="text-muted-foreground">All products are well stocked!</p>
                  </CardContent>
                </Card>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                   {lowStockProducts.map((product) => {
                     // Find the full product data for the edit dialog
                     const fullProduct = products.find(p => p.id === product.id);
                     return (
                     <Card
                       key={product.id}
                       className="border-destructive cursor-pointer hover:shadow-md transition-shadow"
                       role="button"
                       tabIndex={0}
                       onClick={() => {
                         if (fullProduct) {
                           setSelectedProduct(fullProduct);
                           setShowUpdateDialog(true);
                         }
                       }}
                       onKeyDown={(e) => {
                         if ((e.key === 'Enter' || e.key === ' ') && fullProduct) {
                           e.preventDefault();
                           setSelectedProduct(fullProduct);
                           setShowUpdateDialog(true);
                         }
                       }}
                     >
                       <CardHeader>
                         <div className="flex items-start gap-3">
                           {product.image_url && (
                             <div className="flex-shrink-0">
                               <img
                                 src={product.image_url}
                                 alt={product.name}
                                 className="w-16 h-16 object-cover rounded-lg border"
                               />
                             </div>
                           )}
                           <div className="flex-1 min-w-0">
                             <div className="flex items-start justify-between">
                               <div>
                                 <CardTitle className="text-lg">{product.name}</CardTitle>
                                 <CardDescription>SKU: {product.sku}</CardDescription>
                               </div>
                               <AlertTriangle className="h-5 w-5 text-destructive" />
                             </div>
                           </div>
                         </div>
                       </CardHeader>
                       <CardContent>
                          <div className="space-y-2">
                               <div className="flex justify-between items-center">
                                 <span className="text-sm">Current Stock:</span>
                                 <div className="font-medium text-destructive text-right">
                                   <span>{formatInventoryLevel(product.current_stock || 0, product, { showBothUnits: false, primaryUnit: 'purchase' })}</span>
                                 </div>
                               </div>
                             <div className="flex justify-between items-center">
                               <span className="text-sm">Reorder Point:</span>
                               <span className="font-medium">
                                 {formatInventoryLevel(product.reorder_point || 0, product, { showBothUnits: false, primaryUnit: 'purchase' })}
                               </span>
                             </div>
                            {product.cost_per_unit && (
                              <div className="flex justify-between items-center">
                                <span className="text-sm">Unit Cost:</span>
                                <span className="font-medium">${Number(product.cost_per_unit).toFixed(2)}</span>
                              </div>
                            )}
                           {inventoryMetrics.productMetrics[product.id] && (
                             <>
                               <div className="flex justify-between items-center">
                                 <span className="text-sm">Inventory Cost:</span>
                                 <span className="font-medium text-orange-600">
                                   ${inventoryMetrics.productMetrics[product.id].inventoryCost.toFixed(2)}
                                 </span>
                               </div>
                                <div className="flex justify-between items-center">
                                  <span className="text-sm">Inventory Value:</span>
                                  <span className="font-medium text-green-600">
                                    ${inventoryMetrics.productMetrics[product.id].inventoryValue.toFixed(2)}
                                  </span>
                                </div>
                                <div className="mt-2">
                                  <InventoryValueBadge
                                    calculationMethod={inventoryMetrics.productMetrics[product.id].calculationMethod}
                                    markupUsed={inventoryMetrics.productMetrics[product.id].markupUsed}
                                    category={product.category}
                                  />
                                </div>
                             </>
                           )}
                           <Button
                             className="w-full mt-4"
                             size="sm"
                             onClick={(e) => {
                               e.stopPropagation();
                               navigate('/purchase-orders/new', { state: { preselectedProductId: product.id } });
                             }}
                           >
                             Reorder Now
                           </Button>
                         </div>
                       </CardContent>
                    </Card>
                  );})}
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="reconciliation" className="mt-6">
            {selectedRestaurant && (
              <>
                {reconciliationView === 'history' && (
                  <ReconciliationHistory
                    restaurantId={selectedRestaurant.restaurant_id}
                    onStartNew={async () => {
                      await startReconciliation();
                      setReconciliationView('session');
                    }}
                    onResume={async (sessionId) => {
                      await resumeReconciliation(sessionId);
                      setReconciliationView('session');
                    }}
                  />
                )}
                {reconciliationView === 'session' && activeSession && (
                  <ReconciliationSession
                    restaurantId={selectedRestaurant.restaurant_id}
                    onComplete={() => setReconciliationView('summary')}
                    onCancel={() => {
                      setReconciliationView('history');
                    }}
                  />
                )}
                {reconciliationView === 'summary' && (
                  <ReconciliationSummary
                    restaurantId={selectedRestaurant.restaurant_id}
                    onBack={() => setReconciliationView('session')}
                    onComplete={() => {
                      setReconciliationView('history');
                      refetchProducts();
                    }}
                  />
                )}
              </>
            )}
          </TabsContent>

          <TabsContent value="categories" className="mt-6">
            {selectedRestaurant && (
              <InventorySettings restaurantId={selectedRestaurant.restaurant_id} />
            )}
          </TabsContent>
        </Tabs>
      </div>

      {selectedProduct && (
        <ProductUpdateDialog
          open={showUpdateDialog}
          onOpenChange={setShowUpdateDialog}
          product={selectedProduct}
          onUpdate={handleUpdateProduct}
          onEnhance={handleEnhanceProduct}
        />
      )}
      {/* Delete Product Dialog */}
      <DeleteProductDialog
        open={showDeleteDialog}
        onOpenChange={setShowDeleteDialog}
        product={productToDelete}
        onConfirm={handleConfirmDelete}
      />

      {/* Waste Dialog */}
      {showWasteDialog && wasteProduct && selectedRestaurant && (
        <WasteDialog
          open={showWasteDialog}
          onOpenChange={setShowWasteDialog}
          product={wasteProduct}
          restaurantId={selectedRestaurant.restaurant_id}
          onWasteReported={() => {
            refetchProducts();
          }}
        />
      )}

      {/* Transfer Dialog */}
      {showTransferDialog && transferProduct && selectedRestaurant && (
        <TransferDialog
          open={showTransferDialog}
          onOpenChange={setShowTransferDialog}
          product={transferProduct}
          restaurantId={selectedRestaurant.restaurant_id}
          onTransferCompleted={() => {
            refetchProducts();
          }}
        />
      )}

      {/* Quick Inventory Dialog */}
      {quickInventoryProduct && (
        <QuickInventoryDialog
          open={showQuickInventoryDialog}
          onOpenChange={handleCloseQuickInventoryDialog}
          product={quickInventoryProduct}
          mode={scanMode}
          onModeChange={setScanMode}
          onSave={handleQuickInventorySave}
          restaurantId={selectedRestaurant?.restaurant_id || null}
        />
      )}
    </div>
  );
};
