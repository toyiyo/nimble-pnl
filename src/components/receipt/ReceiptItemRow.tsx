import React, { useState, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel } from '@/components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SearchableProductSelector } from '@/components/SearchableProductSelector';
import { 
  CheckCircle, AlertCircle, Plus, ChevronDown, ChevronRight, 
  Package, Sparkles, Barcode, Link2
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ReceiptLineItem } from '@/hooks/useReceiptImport';
import type { Product } from '@/hooks/useProducts';
import { WEIGHT_UNITS, VOLUME_UNITS } from '@/lib/enhancedUnitConversion';
import { PACKAGE_TYPE_OPTIONS } from '@/lib/packageTypes';
import { GroupedUnitSelector } from '@/components/GroupedUnitSelector';

type ConfidenceTier = 'auto-approved' | 'quick-review' | 'needs-attention';

/** Shared className for intent-status badges (keeps all 6 badge nodes consistent). */
const BADGE_CN = 'text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground';

/**
 * Irregular plurals for container types that appear in distributor invoices.
 * Covers units from PACKAGE_TYPE_OPTIONS and the AI prompt's parsedUnit examples.
 */
const IRREGULAR_PLURALS: Record<string, string> = {
  each: 'each',
  box: 'boxes',
  loaf: 'loaves',
  leaf: 'leaves',
  half: 'halves',
  shelf: 'shelves',
};

/**
 * Returns the plural form of a unit label when n !== 1.
 * Falls back to "unit" / "units" when the unit is blank.
 * Uses an irregular-plural lookup table before applying the default +s rule.
 */
function pluralizeUnit(unit: string | null | undefined, n: number | null): string {
  const u = (unit || '').trim() || 'unit';
  if ((n ?? 0) === 1) return u;
  const lower = u.toLowerCase();
  if (lower in IRREGULAR_PLURALS) return IRREGULAR_PLURALS[lower];
  return `${u}s`;
}

export type CategoryQuickFill = { label: string; sizeValue: number; sizeUnit: string; packageType?: string };

interface ReceiptItemRowProps {
  item: ReceiptLineItem;
  index: number;
  tier: ConfidenceTier;
  linkedCount: number;
  products: Product[];
  isImported: boolean;
  onMappingChange: (itemId: string, productId: string | null) => void;
  onQuantityChange: (itemId: string, quantity: number) => void;
  onPriceChange: (itemId: string, price: number) => void;
  onNameChange: (itemId: string, name: string) => void;
  onPackageTypeChange: (itemId: string, packageType: string) => void;
  onSizeValueChange: (itemId: string, sizeValue: number) => void;
  onSizeUnitChange: (itemId: string, sizeUnit: string) => void;
  onSkuChange: (itemId: string, sku: string) => void;
  onApplySuggestion: (item: ReceiptLineItem, field: 'size' | 'package' | 'all') => void;
  onQuickFill: (itemId: string, quickFill: { sizeValue: number; sizeUnit: string; packageType?: string }) => void;
  categoryQuickFills: CategoryQuickFill[];
}

const ReceiptItemRowInner: React.FC<ReceiptItemRowProps> = ({
  item,
  index,
  tier,
  linkedCount,
  products,
  isImported,
  onMappingChange,
  onQuantityChange,
  onPriceChange,
  onNameChange,
  onPackageTypeChange,
  onSizeValueChange,
  onSizeUnitChange,
  onSkuChange,
  onApplySuggestion,
  onQuickFill,
  categoryQuickFills,
}) => {
  // Auto-approved items start collapsed, others start expanded
  const [isOpen, setIsOpen] = useState(tier !== 'auto-approved');

  // The SKU/Barcode input is uncontrolled and commits on blur (see onSkuChange below).
  // Track the last value we actually committed so a blur on an unedited (or already
  // re-blurred) field is a no-op: auto-filled values must only write back when the user
  // genuinely changes them, never merely by tabbing/clicking through the field.
  const skuCommittedRef = useRef(item.parsed_sku || '');

  const hasSuggestions = !!(item.suggested_size_value || item.suggested_package_type);
  const needsSizeInfo = !item.size_value && !item.size_unit && tier !== 'auto-approved';
  const matchedProduct = products.find(p => p.id === item.matched_product_id);

  // Intent-based labels instead of raw confidence %
  const getIntentLabel = (item: ReceiptLineItem) => {
    // Already resolved
    if (item.mapping_status === 'mapped') {
      return <Badge variant="secondary" className={BADGE_CN}>Looks correct</Badge>;
    }
    if (item.mapping_status === 'skipped') {
      return <Badge variant="secondary" className={BADGE_CN}>Skipped</Badge>;
    }
    if (item.mapping_status === 'new_item' && (item.confidence_score || 0) >= 0.8) {
      return <Badge variant="secondary" className={BADGE_CN}>New item</Badge>;
    }

    // Needs attention indicators
    if (!item.matched_product_id && item.mapping_status === 'pending') {
      if ((item.confidence_score || 0) < 0.5) {
        return <Badge variant="secondary" className={BADGE_CN}>No match found</Badge>;
      }
      return <Badge variant="secondary" className={BADGE_CN}>Check mapping</Badge>;
    }

    // Size/unit issues
    if (!item.size_value && !item.size_unit) {
      return <Badge variant="secondary" className={BADGE_CN}>Add size info</Badge>;
    }

    // Price anomaly (simple heuristic - if price seems unusual)
    if (item.parsed_price && item.parsed_price > 100) {
      return <Badge variant="secondary" className={BADGE_CN}>Check price</Badge>;
    }
    
    return null;
  };

  const formatPrice = (price: number | null) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD'
    }).format(price ?? 0);
  };

  const getStatusIcon = () => {
    switch (item.mapping_status) {
      case 'mapped':
        return <CheckCircle className="h-4 w-4 text-foreground" />;
      case 'new_item':
        return <Plus className="h-4 w-4 text-foreground" />;
      case 'skipped':
        return <div className="h-4 w-4 rounded-full border-2 border-muted-foreground/50" />;
      default:
        return <AlertCircle className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const getTierStyles = () => {
    switch (tier) {
      case 'auto-approved':
        return 'bg-muted/30 hover:bg-muted/50';
      case 'quick-review':
        return 'bg-background border-l-2 border-l-foreground/30';
      case 'needs-attention':
        return 'bg-muted/50 border-l-4 border-l-foreground/40';
      default:
        return '';
    }
  };

  // Compact row for auto-approved items
  if (tier === 'auto-approved' && !isOpen) {
    return (
      <div 
        className={cn(
          "flex items-center justify-between px-4 py-3 rounded-lg cursor-pointer transition-colors",
          getTierStyles()
        )}
        onClick={() => setIsOpen(true)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => e.key === 'Enter' && setIsOpen(true)}
        aria-expanded={false}
        aria-label={`${item.parsed_name || item.raw_text}, ${formatPrice(item.parsed_price)}, click to expand`}
      >
        <div className="flex items-center gap-3">
          {getStatusIcon()}
          <span className="font-medium">{item.parsed_name || item.raw_text}</span>
          {matchedProduct && (
            <span className="text-sm text-muted-foreground">→ {matchedProduct.name}</span>
          )}
          {linkedCount > 1 && (
            <Badge variant="outline" className="text-xs">
              <Link2 className="h-3 w-3 mr-1" />
              {linkedCount}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-4">
          {item.size_value && item.size_unit && (
            <Badge variant="secondary" className="font-normal">
              {item.size_value} {item.size_unit}
            </Badge>
          )}
          <span className="text-sm text-muted-foreground">
            {item.parsed_quantity || 1} × {formatPrice((item.parsed_price || 0) / (item.parsed_quantity || 1))}
          </span>
          <span className="font-medium">{formatPrice(item.parsed_price)}</span>
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <div className={cn("rounded-lg border transition-all", getTierStyles())}>
        {/* Collapsible Header */}
        <CollapsibleTrigger className="w-full">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-3">
              {getStatusIcon()}
              <span className="font-medium">{item.parsed_name || item.raw_text}</span>
              {linkedCount > 1 && (
                <Badge variant="outline" className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted border-border/40">
                  <Link2 className="h-3 w-3 mr-1" />
                  {linkedCount} linked
                </Badge>
              )}
              {/* Intent-based status instead of raw confidence % */}
              {getIntentLabel(item)}
            </div>
            <div className="flex items-center gap-4">
              <span className="font-medium">{formatPrice(item.parsed_price)}</span>
              {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </div>
          </div>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="px-4 pb-4 pt-2 space-y-4 border-t">
            {/* Quick actions for items with suggestions */}
            {hasSuggestions && !item.size_value && (
              <div className="flex items-center gap-2 p-2 bg-primary/5 rounded-md">
                <Sparkles className="h-4 w-4 text-primary" />
                <span className="text-sm text-muted-foreground">From catalog:</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onApplySuggestion(item, 'all')}
                  className="h-7 text-xs"
                >
                  Apply {item.suggested_size_value} {item.suggested_size_unit} {item.suggested_package_type}
                </Button>
              </div>
            )}

            {/* Quick fill pills for items needing size info */}
            {needsSizeInfo && categoryQuickFills.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Quick fill:</span>
                <div className="flex flex-wrap gap-1.5">
                  {categoryQuickFills.slice(0, 5).map((qf, i) => (
                    <Button
                      key={i}
                      variant="outline"
                      size="sm"
                      onClick={() => onQuickFill(item.id, qf)}
                      className="h-7 text-xs hover:bg-primary/10 hover:border-primary/50"
                    >
                      {qf.label}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left column: Item details */}
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label htmlFor={`name-${item.id}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Item Name
                    </Label>
                    <Input
                      id={`name-${item.id}`}
                      defaultValue={item.parsed_name || ''}
                      onChange={(e) => onNameChange(item.id, e.target.value)}
                      placeholder="Item name"
                      disabled={isImported}
                      className="h-9"
                    />
                  </div>
                  <div>
                    <Label htmlFor={`sku-${item.id}`} className="text-xs text-muted-foreground flex items-center gap-1">
                      <Barcode className="h-3 w-3" />
                      SKU / Barcode
                    </Label>
                    <Input
                      id={`sku-${item.id}`}
                      defaultValue={item.parsed_sku || ''}
                      onFocus={() => {
                        // Re-baseline against the current source-of-truth value on every focus.
                        // If the last commit attempt failed (updateLineItemMapping resolved
                        // false), `item.parsed_sku` was never advanced, so this lets a plain
                        // focus + blur (no retyping needed) retry the same value instead of
                        // being silently swallowed by the "no intervening edit" guard below.
                        skuCommittedRef.current = item.parsed_sku || '';
                      }}
                      onBlur={(e) => {
                        if (e.target.value !== skuCommittedRef.current) {
                          skuCommittedRef.current = e.target.value;
                          onSkuChange(item.id, e.target.value);
                        }
                      }}
                      placeholder="Scan or type"
                      disabled={isImported}
                      className="h-9"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <Label htmlFor={`qty-${item.id}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Qty
                    </Label>
                    <Input
                      id={`qty-${item.id}`}
                      type="number"
                      defaultValue={item.parsed_quantity ?? ''}
                      onChange={(e) => onQuantityChange(item.id, parseFloat(e.target.value) || 0)}
                      placeholder="1"
                      disabled={isImported}
                      className="h-9"
                    />
                  </div>
                  <div>
                    <Label htmlFor={`price-${item.id}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Total Price
                    </Label>
                    <Input
                      id={`price-${item.id}`}
                      type="number"
                      step="0.01"
                      defaultValue={item.parsed_price ?? ''}
                      onChange={(e) => onPriceChange(item.id, parseFloat(e.target.value) || 0)}
                      placeholder="0.00"
                      disabled={isImported}
                      className="h-9"
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    {item.parsed_quantity && item.parsed_price && (
                      <Badge variant="secondary" className="text-xs">
                        ${((item.parsed_price || 0) / (item.parsed_quantity || 1)).toFixed(2)}/ea
                      </Badge>
                    )}
                  </div>
                </div>

                {/* Pack summary — shown only when pack_quantity > 1 */}
                {(item.pack_quantity ?? 0) > 1 && (
                  <p
                    className="text-[13px] text-muted-foreground"
                    aria-live="polite"
                  >
                    {(() => {
                      const casesCount = Math.max(1, Math.round((item.parsed_quantity ?? 0) / item.pack_quantity!));
                      return (
                        <>
                          {casesCount}{' '}
                          {casesCount === 1 ? 'case' : 'cases'}
                          {' × '}{item.pack_quantity}{' = '}
                          {item.parsed_quantity ?? 0}{' '}
                          {pluralizeUnit(item.package_type || item.parsed_unit, item.parsed_quantity)}
                        </>
                      );
                    })()}
                  </p>
                )}

                {/* Size & Package - only show when needed or expanded */}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <Label htmlFor={`size-${item.id}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Size
                    </Label>
                    <Input
                      id={`size-${item.id}`}
                      type="number"
                      defaultValue={item.size_value ?? ''}
                      onChange={(e) => onSizeValueChange(item.id, parseFloat(e.target.value) || 0)}
                      placeholder="750"
                      disabled={isImported}
                      className="h-9"
                    />
                  </div>
                  <div>
                    <Label htmlFor={`unit-${item.id}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Unit
                    </Label>
                    <GroupedUnitSelector
                      value={item.size_unit || undefined}
                      onValueChange={(value) => onSizeUnitChange(item.id, value)}
                      placeholder="Unit"
                      className="h-9"
                    />
                  </div>
                  <div>
                    <Label htmlFor={`pkg-${item.id}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Package
                    </Label>
                    <Select
                      value={item.package_type || item.parsed_unit || ''}
                      onValueChange={(value) => onPackageTypeChange(item.id, value)}
                      disabled={isImported}
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue placeholder="Type" />
                      </SelectTrigger>
                      <SelectContent className="max-h-[200px]">
                        {PACKAGE_TYPE_OPTIONS.map((group) => (
                          <SelectGroup key={group.label}>
                            <SelectLabel>{group.label}</SelectLabel>
                            {group.options.map((option) => (
                              <SelectItem key={option.value} value={option.value}>
                                {option.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Package Definition - matches inventory details format */}
                {item.size_value && item.size_unit && (item.package_type || item.parsed_unit) && (
                  <div className="p-3 bg-muted/30 border border-border/40 rounded-md">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="w-5 h-5 bg-foreground rounded-full flex items-center justify-center">
                        <span aria-hidden="true" className="text-background text-xs font-bold">✓</span>
                      </div>
                      <span className="text-[13px] font-semibold text-foreground">Your Package Definition:</span>
                    </div>
                    <div className="text-[14px] font-medium text-foreground pl-7">
                      {item.pack_quantity && item.pack_quantity > 1 ? (
                        <>
                          {item.parsed_quantity}{' '}
                          {pluralizeUnit(item.package_type || item.parsed_unit, item.parsed_quantity)},
                          {' '}each containing{' '}
                          <span className="bg-muted px-2 py-0.5 rounded">{item.size_value} {item.size_unit}</span>
                        </>
                      ) : (
                        <>
                          1 {item.package_type || item.parsed_unit || 'unit'} containing{' '}
                          <span className="bg-muted px-2 py-0.5 rounded">{item.size_value} {item.size_unit}</span>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Right column: Product mapping */}
              <div className="space-y-3">
                <div>
                  <Label className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                    Map to Inventory
                  </Label>
                  {isImported ? (
                    <div className="p-2 bg-muted rounded-md text-sm mt-1">
                      {item.mapping_status === 'new_item' ? (
                        <span className="text-foreground">Created as new product</span>
                      ) : item.mapping_status === 'mapped' && matchedProduct ? (
                        <span>{matchedProduct.name}</span>
                      ) : (
                        <span className="text-muted-foreground">Skipped</span>
                      )}
                    </div>
                  ) : (
                    <SearchableProductSelector
                      value={
                        item.mapping_status === 'new_item' ? 'new_item' :
                        item.mapping_status === 'skipped' ? 'skip' :
                        item.matched_product_id
                      }
                      onValueChange={(value) => onMappingChange(item.id, value)}
                      products={products}
                      searchTerm={item.parsed_name || item.raw_text}
                      placeholder="Search or create new..."
                    />
                  )}
                </div>

                {/* New item preview */}
                {item.mapping_status === 'new_item' && (
                  <div className="p-3 bg-muted/30 rounded-lg border border-border/40">
                    <div className="flex items-center gap-2">
                      <Plus className="h-4 w-4 text-foreground" />
                      <span className="text-[13px] text-foreground">
                        Will create: <strong>{item.parsed_name || 'Unnamed item'}</strong>
                      </span>
                    </div>
                    {item.size_value && item.size_unit && (
                      <div className="mt-1 text-[12px] text-muted-foreground">
                        with size: {item.size_value} {item.size_unit} per {item.package_type || 'unit'}
                      </div>
                    )}
                  </div>
                )}

                {/* Raw text reference */}
                <div className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                  <span className="font-medium">Raw: </span>
                  "{item.raw_text}"
                </div>
              </div>
            </div>
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
};

/** Memoized: the review screen passes stable handlers, so a row re-renders only when its props change. */
export const ReceiptItemRow = React.memo(ReceiptItemRowInner);
