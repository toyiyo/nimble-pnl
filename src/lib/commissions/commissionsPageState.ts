/**
 * The state of the Commissions page (D9 "Rights and states").
 *
 * The page shows exactly one state. The checks run in the order of the D9 table.
 */
export type CommissionsView =
  | 'loading'
  | 'no-access'
  | 'error'
  | 'no-pos'
  | 'no-item-feed'
  | 'not-set-up'
  | 'setup'
  | 'tabs'
  | 'tabs-read-only';

export interface CommissionsViewInput {
  /** `usePermissions().isResolved` (F15). */
  permissionsResolved: boolean;
  /** `view:payroll`. */
  canView: boolean;
  /** `edit:payroll`. */
  canEdit: boolean;
  /** True while a read for the page is in progress. */
  isLoading: boolean;
  /** The first read error, or null. */
  error: unknown;
  /** `focus_connected` from `get_commission_lines` (D3). */
  focusConnected: boolean;
  /** `toast_connected` from `get_commission_lines`. */
  toastConnected: boolean;
  /** `focus_item_feed` from `get_commission_lines` (D3). */
  focusItemFeed: boolean;
  /** True when the restaurant has one or more commission rules. */
  hasRules: boolean;
}

export function resolveCommissionsView(input: CommissionsViewInput): CommissionsView {
  if (!input.permissionsResolved) return 'loading';
  // The page reads no data without view rights, so this check comes before the data load.
  if (!input.canView) return 'no-access';
  if (input.isLoading) return 'loading';
  if (input.error) return 'error';
  if (!input.focusConnected && !input.toastConnected) return 'no-pos';
  // Toast always has an item feed. Only a Focus-only restaurant needs the Focus item feed.
  if (!input.toastConnected && !input.focusItemFeed) return 'no-item-feed';
  if (!input.hasRules) return input.canEdit ? 'setup' : 'not-set-up';
  return input.canEdit ? 'tabs' : 'tabs-read-only';
}

export const COMMISSIONS_TABS = ['payouts', 'items', 'people'] as const;
export type CommissionsTab = (typeof COMMISSIONS_TABS)[number];

/** Read `?tab=` (D9). A missing or unknown value gives the default tab, `payouts`. */
export function parseCommissionsTab(value: string | null): CommissionsTab {
  return COMMISSIONS_TABS.find((tab) => tab === value) ?? 'payouts';
}
