import type { ComponentProps } from 'react';

import { CategoriesSection } from '@/components/sales-posting/CategoriesSection';
import { MainAccountsSection } from '@/components/sales-posting/MainAccountsSection';
import { PaymentNamesSection } from '@/components/sales-posting/PaymentNamesSection';

type MainProps = ComponentProps<typeof MainAccountsSection>;
type CategoryProps = ComponentProps<typeof CategoriesSection>;
type PaymentProps = ComponentProps<typeof PaymentNamesSection>;

interface AccountsTabProps {
  accounts: MainProps['accounts'];
  tenders: PaymentProps['tenders'];
  sources: PaymentProps['sources'];
  canEdit: boolean;
  isSaving: boolean;
  onSaveAccounts: MainProps['onSave'];
  onAddAccount: MainProps['onAdd'];
  onResetCategories: CategoryProps['onReset'];
  onSaveTender: PaymentProps['onSave'];
}

export function AccountsTab({
  accounts, tenders, sources, canEdit, isSaving, onSaveAccounts, onAddAccount, onResetCategories, onSaveTender,
}: Readonly<AccountsTabProps>) {
  const shared = { canEdit, isSaving };
  return (
    <div className="space-y-6">
      <MainAccountsSection accounts={accounts} onSave={onSaveAccounts} onAdd={onAddAccount} {...shared} />
      <CategoriesSection accounts={accounts} onSave={onSaveAccounts} onReset={onResetCategories} {...shared} />
      <PaymentNamesSection tenders={tenders} sources={sources} onSave={onSaveTender} canEdit={canEdit} />
    </div>
  );
}
