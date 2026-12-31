/**
 * The payroll providers of the list. The SQL function `payroll_known_providers`
 * has the same keys and names, and the words that find the provider in a bank line.
 */
export const PAYROLL_PROVIDERS = [
  { key: 'adp', label: 'ADP' },
  { key: 'gusto', label: 'Gusto' },
  { key: 'homebase', label: 'Homebase Payroll' },
  { key: 'onpay', label: 'OnPay' },
  { key: 'patriot', label: 'Patriot Software' },
  { key: 'paychex', label: 'Paychex' },
  { key: 'paycom', label: 'Paycom' },
  { key: 'paycor', label: 'Paycor' },
  { key: 'paylocity', label: 'Paylocity' },
  { key: 'quickbooks', label: 'QuickBooks Payroll' },
  { key: 'rippling', label: 'Rippling' },
  { key: 'square', label: 'Square Payroll' },
  { key: 'surepayroll', label: 'SurePayroll' },
  { key: 'toast', label: 'Toast Payroll' },
] as const;

export type PayrollProvider = (typeof PAYROLL_PROVIDERS)[number]['key'] | 'other';

export interface ProviderChoice {
  provider: PayrollProvider;
  /** The name that the person types. Only `other` has one. */
  provider_name?: string | null;
}

export function providerLabel(choice: ProviderChoice | null): string | null {
  if (!choice) return null;
  if (choice.provider === 'other') return choice.provider_name?.trim() || null;
  return PAYROLL_PROVIDERS.find(({ key }) => key === choice.provider)?.label ?? null;
}

export function providerError(choice: ProviderChoice | null): string | null {
  if (!choice) return 'Select the payroll provider.';
  return providerLabel(choice) ? null : 'Type the name of the payroll provider.';
}

/** The fields of the request. A known provider sends no name. */
export function providerFields({ provider, provider_name }: ProviderChoice): { provider: PayrollProvider; provider_name?: string } {
  return provider === 'other' ? { provider, provider_name: provider_name?.trim() ?? '' } : { provider };
}
