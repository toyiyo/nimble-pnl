import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { StatementAccountSelect } from '@/components/banking/StatementAccountSelect';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useBankLedgerLinks } from '@/hooks/useBankLedgerLinks';
import { useBankStatementImport, isLineImportable, type BankStatementLine, type BankStatementUpload } from '@/hooks/useBankStatementImport';
import { FileText, Check, Edit, Building2, Loader2, AlertCircle, AlertTriangle, X, Plus, Copy, Trash2 } from 'lucide-react';
import { format } from 'date-fns';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from '@/lib/utils';

interface BankStatementReviewProps {
  statementUploadId: string;
  onImportComplete: () => void;
}

export const BankStatementReview: React.FC<BankStatementReviewProps> = ({
  statementUploadId,
  onImportComplete,
}) => {
  const [lines, setLines] = useState<BankStatementLine[]>([]);
  const [statement, setStatement] = useState<BankStatementUpload | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [bankId, setBankId] = useState('');
  const { selectedRestaurant } = useRestaurantContext();
  const { data: banks = [] } = useBankLedgerLinks(selectedRestaurant?.restaurant_id);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{
    transaction_date: string | null;
    description: string;
    amount: number | null;
  } | null>(null);

  const {
    getBankStatementDetails,
    getBankStatementLines,
    updateStatementLine,
    toggleLineExclusion,
    importStatementLines,
  } = useBankStatementImport();

  const loadStatementData = async () => {
    setLoading(true);
    const [statementData, linesData] = await Promise.all([
      getBankStatementDetails(statementUploadId),
      getBankStatementLines(statementUploadId),
    ]);
    setStatement(statementData);
    setLines(linesData);
    setLoading(false);
  };

  useEffect(() => {
    loadStatementData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statementUploadId]);

  const handleEdit = (line: BankStatementLine) => {
    setEditingLineId(line.id);
    setEditForm({
      transaction_date: line.transaction_date,
      description: line.description,
      amount: line.amount,
    });
  };

  const handleSaveEdit = async () => {
    if (!editingLineId || !editForm) return;

    // Validate required fields before saving
    if (!editForm.transaction_date || !editForm.description || editForm.amount === null) {
      return; // Don't save if validation fails - keep in edit mode
    }

    const success = await updateStatementLine(editingLineId, editForm);
    if (success) {
      setEditingLineId(null);
      setEditForm(null);
      loadStatementData();
    }
  };

  const handleCancelEdit = () => {
    setEditingLineId(null);
    setEditForm(null);
  };

  const handleToggleExclusion = async (lineId: string, currentlyExcluded: boolean) => {
    const success = await toggleLineExclusion(lineId, !currentlyExcluded);
    if (success) {
      loadStatementData();
    }
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const success = await importStatementLines(statementUploadId, bankId || undefined);
      if (success) {
        onImportComplete();
      }
    } finally {
      setImporting(false);
    }
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
    }).format(amount);
  };

  const renderStatusBadge = (line: BankStatementLine) => {
    if (line.is_imported) {
      return (
        <Badge variant="outline" className="bg-green-100 text-green-800">
          <Check className="w-3 h-3 mr-1" />
          Imported
        </Badge>
      );
    }
    if (line.user_excluded) {
      return (
        <Badge variant="outline" className="bg-gray-100 text-gray-600">
          <X className="w-3 h-3 mr-1" />
          Excluded
        </Badge>
      );
    }
    if (line.has_validation_error) {
      return (
        <Badge variant="destructive" className="gap-1">
          <AlertCircle className="w-3 h-3" />
          Has Errors
        </Badge>
      );
    }
    return <Badge variant="secondary">Pending</Badge>;
  };

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-96" />
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!statement) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <p className="text-muted-foreground">Statement not found</p>
        </CardContent>
      </Card>
    );
  }

  const unimportedLines = lines.filter((line) => !line.is_imported);
  const excludedLines = unimportedLines.filter((line) => line.user_excluded);
  const duplicateLines = unimportedLines.filter((line) => line.is_potential_duplicate);
  const previouslyDeletedLines = unimportedLines.filter((line) => line.was_previously_deleted);
  // Use the shared isLineImportable predicate to ensure UI count matches actual import behavior
  const validLines = lines.filter((line) => isLineImportable(line));
  const invalidLines = unimportedLines.filter((line) => !isLineImportable(line) && !line.user_excluded);

  return (
    <div className="space-y-6">
      {/* Duplicate Detection Alert */}
      {duplicateLines.length > 0 && (
        <Alert className="border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20">
          <Copy className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          <AlertDescription className="text-amber-700 dark:text-amber-300">
            <strong>{duplicateLines.length} potential duplicate{duplicateLines.length === 1 ? '' : 's'} detected</strong>
            <p className="mt-1 text-sm">
              These transactions match existing records by date and amount. High-confidence duplicates have been auto-excluded.
              You can include them using the actions column if needed.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* Previously Deleted Alert */}
      {previouslyDeletedLines.length > 0 && (
        <Alert className="border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20">
          <Trash2 className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          <AlertDescription className="text-amber-700 dark:text-amber-300">
            <strong>{previouslyDeletedLines.length} previously deleted transaction{previouslyDeletedLines.length === 1 ? '' : 's'} detected</strong>
            <p className="mt-1 text-sm">
              These transactions were previously imported and then deleted. They have been auto-excluded to prevent re-importing.
              You can include them using the actions column if you want to re-import them.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* Validation Warning Alert */}
      {(invalidLines.length > 0 || excludedLines.length > 0) && (
        <Alert variant={invalidLines.length > 0 ? "destructive" : "default"}>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {invalidLines.length > 0 && (
              <>
                <strong>{invalidLines.length} transaction{invalidLines.length !== 1 ? 's have' : ' has'} validation errors</strong>
                <p className="mt-2 text-sm">
                  These transactions are highlighted in red below. You must edit them to fix the errors before they can be imported.
                  Common issues include missing amounts, invalid dates, or missing descriptions.
                </p>
              </>
            )}
            {excludedLines.length > 0 && (
              <p className={invalidLines.length > 0 ? "mt-3 text-sm" : "text-sm"}>
                <strong>{excludedLines.length} transaction{excludedLines.length !== 1 ? 's are' : ' is'} excluded</strong> and will be skipped during import.
                {duplicateLines.length > 0 && ` (${duplicateLines.length} potential duplicate${duplicateLines.length === 1 ? '' : 's'} auto-excluded)`}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Statement Summary */}
      <Card className="bg-gradient-to-br from-primary/5 via-accent/5 to-transparent border-primary/10">
        <CardHeader>
          <div className="flex items-center gap-3">
            <Building2 className="h-6 w-6 text-primary" />
            <div>
              <CardTitle className="text-2xl bg-gradient-to-r from-primary to-accent bg-clip-text text-transparent">
                {statement.bank_name || 'Bank Statement'}
              </CardTitle>
              <CardDescription>
                {statement.file_name}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">Statement Period</p>
              <p className="font-medium">
                {statement.statement_period_start && statement.statement_period_end
                  ? `${format(new Date(statement.statement_period_start), 'MMM d, yyyy')} - ${format(new Date(statement.statement_period_end), 'MMM d, yyyy')}`
                  : 'Not specified'}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">Total Credits</p>
              <p className="font-medium text-green-600">
                +{formatCurrency(statement.total_credits || 0)}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">Total Debits</p>
              <p className="font-medium text-red-600">
                -{formatCurrency(statement.total_debits || 0)}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* A PDF statement has no account until the user picks one */}
      {!statement.connected_bank_id && selectedRestaurant && validLines.length > 0 && (
        <div className="rounded-xl border border-border/40 bg-muted/30 p-4 max-w-md">
          <StatementAccountSelect
            key={statement.id}
            id="statement-account"
            restaurantId={selectedRestaurant.restaurant_id}
            banks={banks}
            value={bankId}
            suggestedName={statement.bank_name}
            onChange={setBankId}
          />
        </div>
      )}

      {/* Transactions Table */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>Review Transactions</CardTitle>
              <CardDescription>
                {validLines.length} ready to import
                {invalidLines.length > 0 && ` • ${invalidLines.length} need correction`}
                {excludedLines.length > 0 && ` • ${excludedLines.length} excluded`}
              </CardDescription>
            </div>
            <Button
              onClick={handleImport}
              disabled={validLines.length === 0 || importing || (!statement.connected_bank_id && !bankId)}
              className="gap-2"
            >
              {importing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Importing...
                </>
              ) : (
                <>
                  <Check className="h-4 w-4" />
                  Import {validLines.length} Valid Transaction{validLines.length !== 1 ? 's' : ''}
                </>
              )}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {lines.length === 0 ? (
            <div className="text-center py-12">
              <FileText className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
              <p className="text-muted-foreground">No transactions found</p>
            </div>
          ) : (
            <div className="border rounded-lg">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((line) => {
                    const hasError = line.has_validation_error;
                    const validationErrors = line.validation_errors || {};
                    
                    return (
                      <TableRow 
                        key={line.id}
                        className={cn(hasError && "bg-red-50 border-l-4 border-l-red-500")}
                      >
                        <TableCell>
                          {editingLineId === line.id ? (
                            <div className="space-y-1">
                              <Input
                                type="date"
                                value={editForm?.transaction_date || ''}
                                onChange={(e) =>
                                  setEditForm({ ...editForm!, transaction_date: e.target.value })
                                }
                                className={cn("w-40", validationErrors.date && "border-red-500")}
                              />
                              {validationErrors.date && (
                                <p className="text-xs text-red-600">{validationErrors.date}</p>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1">
                              {line.transaction_date ? (
                                <span>{format(new Date(line.transaction_date), 'MMM d, yyyy')}</span>
                              ) : (
                                <span className="text-red-600 text-sm flex items-center gap-1">
                                  <AlertCircle className="h-3 w-3" />
                                  Missing
                                </span>
                              )}
                              {hasError && validationErrors.date && (
                                <p className="text-xs text-red-600">{validationErrors.date}</p>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          {editingLineId === line.id ? (
                            <div className="space-y-1">
                              <Input
                                value={editForm?.description || ''}
                                onChange={(e) =>
                                  setEditForm({ ...editForm!, description: e.target.value })
                                }
                                className={cn("min-w-[200px]", validationErrors.description && "border-red-500")}
                              />
                              {validationErrors.description && (
                                <p className="text-xs text-red-600">{validationErrors.description}</p>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <span className="line-clamp-2">{line.description || 'Unknown'}</span>
                              {line.source_account && (
                                <Badge variant="outline" className="text-[10px] text-muted-foreground font-normal">
                                  {line.source_account}
                                </Badge>
                              )}
                              {hasError && validationErrors.description && (
                                <p className="text-xs text-red-600">{validationErrors.description}</p>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {editingLineId === line.id ? (
                            <div className="space-y-1">
                              <Input
                                type="number"
                                step="0.01"
                                value={editForm?.amount ?? ''}
                                onChange={(e) =>
                                  setEditForm({ ...editForm!, amount: e.target.value ? parseFloat(e.target.value) : null })
                                }
                                className={cn("w-32 text-right", validationErrors.amount && "border-red-500")}
                              />
                              {validationErrors.amount && (
                                <p className="text-xs text-red-600">{validationErrors.amount}</p>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1">
                              {line.amount !== null ? (
                                <span
                                  className={cn(
                                    'font-medium',
                                    line.amount < 0 ? 'text-red-600' : 'text-green-600'
                                  )}
                                >
                                  {formatCurrency(line.amount)}
                                </span>
                              ) : (
                                <span className="text-red-600 text-sm flex items-center gap-1 justify-end">
                                  <AlertCircle className="h-3 w-3" />
                                  Missing
                                </span>
                              )}
                              {hasError && validationErrors.amount && (
                                <p className="text-xs text-red-600">{validationErrors.amount}</p>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={line.transaction_type === 'debit' ? 'destructive' : 'default'}>
                            {line.transaction_type}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            {renderStatusBadge(line)}
                            {line.is_potential_duplicate && (
                              <Badge
                                variant="outline"
                                className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/20 dark:text-amber-400 dark:border-amber-800 gap-1"
                                title={`Potential duplicate (${Math.round((line.duplicate_confidence || 0) * 100)}% confidence)`}
                              >
                                <Copy className="w-3 h-3" />
                                Duplicate
                              </Badge>
                            )}
                            {line.was_previously_deleted && (
                              <Badge
                                variant="outline"
                                className="text-[11px] px-1.5 py-0.5 bg-amber-500/10 border-amber-500/20 text-amber-600 gap-1"
                                title="This transaction was previously imported and then deleted"
                              >
                                <Trash2 className="w-3 h-3" />
                                Previously deleted
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          {!line.is_imported && (
                            <div className="flex justify-end gap-2">
                              {editingLineId === line.id ? (
                                <>
                                  <Button
                                    size="sm"
                                    variant="default"
                                    onClick={handleSaveEdit}
                                  >
                                    Save
                                </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={handleCancelEdit}
                                  >
                                    Cancel
                                  </Button>
                                </>
                              ) : (
                                <>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleEdit(line)}
                                    title="Edit transaction"
                                  >
                                    <Edit className="h-3 w-3" />
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant={line.user_excluded ? "default" : "ghost"}
                                    onClick={() => handleToggleExclusion(line.id, line.user_excluded)}
                                    title={line.user_excluded ? "Include in import" : "Exclude from import"}
                                  >
                                    {line.user_excluded ? (
                                      <Plus className="h-3 w-3" />
                                    ) : (
                                      <X className="h-3 w-3" />
                                    )}
                                  </Button>
                                </>
                              )}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
