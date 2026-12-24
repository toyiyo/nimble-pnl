/**
 * The policy on categorization_rules permits a write only by an owner or a
 * manager. With no role, the restaurant did not load yet: the server decides.
 */
export const canChangeRules = (role: string | undefined): boolean =>
  role === undefined || role === 'owner' || role === 'manager';
