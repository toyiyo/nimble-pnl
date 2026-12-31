import { useState } from 'react';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { PageHeader } from '@/components/PageHeader';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { usePermissions } from '@/hooks/usePermissions';
import { useChartOfAccounts } from '@/hooks/useChartOfAccounts';
import { Plus, Wallet, TrendingDown, TrendingUp, DollarSign, ShoppingCart, Users, FolderPlus, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import { AccountDialog } from '@/components/AccountDialog';

const accountTypeIcons = {
  asset: Wallet,
  liability: TrendingDown,
  equity: Users,
  revenue: TrendingUp,
  expense: ShoppingCart,
  cogs: DollarSign,
};

const accountTypeColors = {
  asset: 'text-emerald-600 dark:text-emerald-400',
  liability: 'text-red-600 dark:text-red-400',
  equity: 'text-purple-600 dark:text-purple-400',
  revenue: 'text-blue-600 dark:text-blue-400',
  expense: 'text-orange-600 dark:text-orange-400',
  cogs: 'text-amber-600 dark:text-amber-400',
};

export default function ChartOfAccounts() {
  const { selectedRestaurant } = useRestaurantContext();
  const { hasCapability } = usePermissions();
  const canEditAccounts = hasCapability('edit:chart_of_accounts');
  const { accounts, loading, createDefaultAccounts, fetchAccounts } = useChartOfAccounts(selectedRestaurant?.restaurant_id || null);
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const [selectedParentAccount, setSelectedParentAccount] = useState<{ id: string; name: string; type: string; code: string } | undefined>();

  // Separate parent and sub-accounts
  const parentAccounts = accounts.filter(acc => !acc.parent_account_id);
  const subAccountsMap = accounts.reduce((acc, account) => {
    if (account.parent_account_id) {
      if (!acc[account.parent_account_id]) {
        acc[account.parent_account_id] = [];
      }
      acc[account.parent_account_id].push(account);
    }
    return acc;
  }, {} as Record<string, typeof accounts>);

  const groupedAccounts = parentAccounts.reduce((acc, account) => {
    if (!acc[account.account_type]) {
      acc[account.account_type] = [];
    }
    acc[account.account_type].push(account);
    return acc;
  }, {} as Record<string, typeof accounts>);

  if (loading) {
    return (
      <div className="p-8">
        <PageHeader 
          icon={Wallet}
          iconVariant="emerald"
          title="Chart of Accounts" 
          subtitle="Manage your accounting categories"
        />
        <div className="mt-8">Loading...</div>
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <div className="p-8">
        <PageHeader 
          icon={Wallet}
          iconVariant="emerald"
          title="Chart of Accounts" 
          subtitle="Manage your accounting categories"
        />
        <PagePurpose page="/chart-of-accounts" className="mt-6" />
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Set Up Your Chart of Accounts</CardTitle>
            <CardDescription>
              Start here. One click makes a list of categories for a restaurant, such as Food Cost and Rent. You can
              change the list later.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {canEditAccounts ? (
              <Button onClick={createDefaultAccounts} size="lg">
                <Plus className="mr-2 h-5 w-5" />
                Create Default Accounts
              </Button>
            ) : (
              <p className="text-[14px] text-foreground">The owner or the accountant creates the list.</p>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8">
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between mb-6 md:mb-8 gap-4">
        <PageHeader 
          icon={Wallet}
          iconVariant="emerald"
          title="Chart of Accounts" 
          subtitle="Manage your accounting categories and subcategories"
        />
        <Button 
          onClick={() => {
            setSelectedParentAccount(undefined);
            setAccountDialogOpen(true);
          }}
          size="lg"
        >
          <Plus className="mr-2 h-5 w-5" />
          Add Account
        </Button>
      </div>

      <PagePurpose page="/chart-of-accounts" className="mb-6" />

      {/* Labor Cost Categorization Info */}
      <Alert className="mb-6 bg-gradient-to-r from-blue-500/10 to-indigo-500/10 border-blue-500/20">
        <Info className="h-5 w-5 text-blue-600" />
        <AlertTitle className="text-blue-900 dark:text-blue-100 font-semibold">
          Understanding Labor Costs in Reports
        </AlertTitle>
        <AlertDescription className="text-blue-800 dark:text-blue-200 space-y-2">
          <p>
            Your labor costs in performance reports show <strong>two types</strong>:
          </p>
          <ol className="list-decimal list-inside space-y-1 ml-2">
            <li><strong>Pending Payroll (Scheduled)</strong>: Employee time punches showing labor you owe</li>
            <li><strong>Actual Payroll (Paid)</strong>: Bank transactions and checks showing money you've paid out</li>
          </ol>
          <p className="pt-2">
            <strong>This follows the same pattern as expenses:</strong> Just like pending outflows vs. posted transactions, 
            you can see both what you've scheduled to pay and what you've actually paid. This helps you track cash flow 
            and ensure payroll is processed correctly.
          </p>
          <p className="pt-1">
            <strong>Categorize freely:</strong> You can categorize salary/payroll bank transactions to Labor accounts (6000-6011) 
            regardless of whether you have time punches. Both sources will show separately in reports until they're matched.
          </p>
          <p className="pt-1">
            <strong>Note:</strong> Labor expenses are automatically excluded from "Other Expenses" in your reports.
          </p>
        </AlertDescription>
      </Alert>

      <div className="mt-8 space-y-6">
        {Object.entries(groupedAccounts).map(([type, typeAccounts]) => {
          const Icon = accountTypeIcons[type as keyof typeof accountTypeIcons];
          const colorClass = accountTypeColors[type as keyof typeof accountTypeColors];

          return (
            <Card key={type}>
              <CardHeader>
                <div className="flex items-center gap-3">
                  <div className={cn("w-10 h-10 rounded-lg flex items-center justify-center bg-muted", colorClass)}>
                    <Icon className="h-5 w-5" />
                  </div>
                  <div>
                    <CardTitle className="capitalize">{type}</CardTitle>
                    <CardDescription>{typeAccounts.length} accounts</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {typeAccounts.map((account) => {
                    const subAccounts = subAccountsMap[account.id] || [];
                    return (
                      <div key={account.id} className="space-y-2">
                        <div className="flex flex-col md:flex-row items-start md:items-center justify-between p-3 rounded-lg border bg-card hover:bg-muted/30 transition-colors group gap-3">
                          <div className="flex items-start md:items-center gap-3 flex-1 w-full">
                            <Badge variant="outline" className="font-mono shrink-0">
                              {account.account_code}
                            </Badge>
                            <div className="flex-1 min-w-0">
                              <div className="font-medium break-words">{account.account_name}</div>
                              {account.description && (
                                <div className="text-sm text-muted-foreground break-words">{account.description}</div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center justify-end gap-2 w-full md:w-auto">
                            {account.is_system_account && (
                              <Badge variant="secondary" className="text-xs">System</Badge>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="md:opacity-0 md:group-hover:opacity-100 transition-opacity shrink-0"
                              onClick={() => {
                                setSelectedParentAccount({
                                  id: account.id,
                                  name: account.account_name,
                                  type: account.account_type,
                                  code: account.account_code,
                                });
                                setAccountDialogOpen(true);
                              }}
                            >
                              <FolderPlus className="h-4 w-4 md:mr-1" />
                              <span className="hidden md:inline">Add Sub</span>
                            </Button>
                          </div>
                        </div>
                        
                        {/* Sub-accounts */}
                        {subAccounts.length > 0 && (
                          <div className="ml-8 space-y-2">
                            {subAccounts.map((subAccount) => (
                              <div
                                key={subAccount.id}
                                className="flex flex-col md:flex-row items-start md:items-center justify-between p-3 rounded-lg border bg-muted/20 hover:bg-muted/40 transition-colors gap-3"
                              >
                                <div className="flex items-start md:items-center gap-3 flex-1 w-full">
                                  <Badge variant="outline" className="font-mono shrink-0 text-xs">
                                    {subAccount.account_code}
                                  </Badge>
                                  <div className="flex-1 min-w-0">
                                    <div className="font-medium break-words text-sm">{subAccount.account_name}</div>
                                    {subAccount.description && (
                                      <div className="text-xs text-muted-foreground break-words">{subAccount.description}</div>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center justify-end gap-2 w-full md:w-auto">
                                  {subAccount.is_system_account && (
                                    <Badge variant="secondary" className="text-xs">System</Badge>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <AccountDialog
        open={accountDialogOpen}
        onOpenChange={setAccountDialogOpen}
        restaurantId={selectedRestaurant?.restaurant_id || ''}
        parentAccount={selectedParentAccount}
        onSuccess={() => {}} 
      />
    </div>
  );
}
