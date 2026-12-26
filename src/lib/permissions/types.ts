/**
 * Permission Types
 *
 * Defines the core types for the role-based permission system.
 * This is the foundation for all permission checking throughout the app.
 */

/**
 * All possible roles in the system.
 *
 * Internal roles (full team members):
 * - owner: Full access to all features
 * - manager: Most features except some admin
 * - operations_manager: All operations except accounting and admin
 * - chef: Recipes and inventory focus
 * - staff: Employee self-service only
 * - kiosk: Time clock only
 *
 * Collaborator roles (external specialists):
 * - collaborator_accountant: Financial data access
 * - collaborator_inventory: Inventory management access
 * - collaborator_chef: Recipe development access
 * - collaborator_operations_manager: Scheduling, labor, tips, and inventory
 *   operations access (view-only payroll/employees), isolated from admin
 *   and accounting surfaces
 * - collaborator_tax_preparer: Read-only access to the books, and the tax
 *   package. It changes only the tax lines and cannot post an entry
 */
export type Role =
  | 'owner'
  | 'manager'
  | 'operations_manager'
  | 'chef'
  | 'staff'
  | 'kiosk'
  | 'collaborator_accountant'
  | 'collaborator_inventory'
  | 'collaborator_chef'
  | 'collaborator_operations_manager'
  | 'collaborator_tax_preparer';

/**
 * Fine-grained capabilities that roles can have.
 * Format: action:resource (e.g., 'view:transactions', 'edit:recipes')
 *
 * This is the atomic unit of permission checking.
 */
export type Capability =
  // Dashboard & General
  | 'view:dashboard'
  | 'view:ai_assistant'

  // Financial capabilities (accountant surface)
  | 'view:transactions'
  | 'edit:transactions'
  | 'view:banking'
  | 'edit:banking'
  | 'view:expenses'
  | 'edit:expenses'
  | 'view:financial_statements'
  | 'view:chart_of_accounts'
  | 'edit:chart_of_accounts'
  | 'view:invoices'
  | 'edit:invoices'
  | 'view:customers'
  | 'edit:customers'
  | 'view:financial_intelligence'
  // view:assets/edit:assets: existed in the SQL user_has_capability CASE
  // (accountant-only branch) but not here — see the roles-and-areas design
  // doc's "defect 1". Added to close that drift; both resolve through the
  // 'books' area (view/manage respectively) in src/lib/permissions/areas.ts.
  | 'view:assets'
  | 'edit:assets'
  // The tax package page: the year-end download and the tax line map
  | 'view:tax_package'
  | 'edit:tax_line_map'

  // Inventory capabilities (inventory surface)
  | 'view:inventory'
  | 'edit:inventory'
  | 'view:inventory_audit'
  | 'edit:inventory_audit'
  | 'view:purchase_orders'
  | 'edit:purchase_orders'
  | 'view:receipt_import'
  | 'edit:receipt_import'
  | 'view:reports'
  | 'view:pending_outflows'
  | 'edit:pending_outflows'
  | 'view:inventory_transactions'
  | 'edit:inventory_transactions'

  // Recipe capabilities (chef surface)
  | 'view:recipes'
  | 'edit:recipes'
  | 'view:prep_recipes'
  | 'edit:prep_recipes'
  | 'view:batches'
  | 'edit:batches'

  // Operations capabilities
  | 'view:pos_sales'
  | 'view:scheduling'
  | 'edit:scheduling'
  | 'view:payroll'
  | 'edit:payroll'
  | 'view:tips'
  | 'edit:tips'
  | 'view:time_punches'
  | 'edit:time_punches'

  // Admin capabilities
  | 'view:team'
  | 'manage:team'
  | 'view:employees'
  | 'manage:employees'
  | 'view:settings'
  | 'edit:settings'
  | 'view:integrations'
  | 'manage:integrations'
  | 'view:collaborators'
  | 'manage:collaborators'

  // Reviews (public review funnel: pages, QR codes, guest feedback)
  | 'view:reviews'
  | 'manage:reviews'

  // Goals (item sales targets and progress)
  | 'view:goals'
  | 'manage:goals'

  // Sensitive-data flags (roles-and-areas design). Cross-cutting switches
  // that apply *inside* whatever areas a role already holds, resolved from
  // `role_flags` rather than from an area+level grant — see
  // src/lib/permissions/areas.ts's `expandAreas`.
  | 'view:costs'
  | 'view:pay_rates'
  | 'view:employee_pii';

/**
 * Role category for grouping in UI and determining behavior
 */
export type RoleCategory = 'internal' | 'collaborator';

/**
 * Which door a role comes through.
 *
 * `category` ('internal' | 'collaborator') describes *tenancy* and cannot
 * express this: 'internal' contains both chef (platform access) and staff
 * (self-service only), which is precisely the distinction users get wrong
 * when inviting people.
 *
 * - platform:     signs into EasyShiftHQ proper
 * - employee:     self-service app only (clock in, own schedule, time off)
 * - collaborator: external specialist, isolated to one surface
 * - device:       shared credential, not a person — never invitable by email
 */
export type AccessGroup = 'platform' | 'employee' | 'collaborator' | 'device';

/**
 * Role metadata for UI rendering and navigation
 */
export interface RoleMetadata {
  role: Role;
  label: string;
  description: string;
  category: RoleCategory;
  accessGroup: AccessGroup;
  landingPath: string;
  color: 'default' | 'secondary' | 'outline' | 'destructive';
}

/**
 * Collaborator preset for the invite flow
 */
export interface CollaboratorPreset {
  role: Role;
  title: string;
  description: string;
  features: string[];
}
