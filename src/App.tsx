import { lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { RestaurantProvider, useRestaurantContext } from "@/contexts/RestaurantContext";
import { ViewModeProvider, useViewMode } from "@/contexts/ViewModeContext";
import { AppHeader } from "@/components/AppHeader";
import { SkipToContent, MAIN_CONTENT_ID } from "@/components/SkipToContent";
import { AppSidebar } from "@/components/AppSidebar";
import { CONNECT_AI_PATH } from "@/components/AppSidebar.nav.data";
import { SidebarProvider } from "@/components/ui/sidebar";
import { InstallBanner } from "@/components/InstallBanner";
import { SpeedInsightsGate } from '@/components/SpeedInsightsGate';
import { PersonalViewBanner } from "@/components/PersonalViewBanner";
import { useIsMobile } from '@/hooks/use-mobile';
import { MobileLayout } from '@/components/employee/MobileLayout';
import { grantMap } from '@/lib/permissions/areas';
import { customCollaboratorRoutes } from '@/lib/permissions/routeAreas';
import Index from "./pages/Index";
import Auth from "./pages/Auth";
import Team from "./pages/Team";
import Integrations from "./pages/Integrations";
import Recipes from "./pages/Recipes";
import POSSales from "./pages/POSSales";
import Reports from "./pages/Reports";
import RestaurantSettings from "./pages/RestaurantSettings";
import SquareCallback from "./pages/SquareCallback";
import CloverCallback from "./pages/CloverCallback";
import ToastCallback from "./pages/ToastCallback";
import { AcceptInvitation } from "./pages/AcceptInvitation";
import { Inventory } from "./pages/Inventory";
import InventoryAudit from "./pages/InventoryAudit";
import NotFound from "./pages/NotFound";
import { ReceiptImport } from "@/pages/ReceiptImport";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import Unsubscribe from "./pages/Unsubscribe";
// Lazy on purpose. The public review page pulls in two webfonts and the
// Counter stylesheet that no authenticated user will ever render; every other
// route here is a static import, so adding this one the same way would
// silently defeat the isolation.
const ReviewPage = lazy(() => import("./pages/ReviewPage"));
const ReturningGuests = lazy(() => import("./pages/ReturningGuests"));
const Goals = lazy(() => import("./pages/Goals"));
const TaxPackage = lazy(() => import("./pages/TaxPackage"));
const Accounting = lazy(() => import("./pages/Accounting"));
const Loans = lazy(() => import("./pages/Loans"));
const Reconcile = lazy(() => import("./pages/Reconcile"));
const MonthClose = lazy(() => import("./pages/MonthClose"));
const ConnectAi = lazy(() => import("./pages/ConnectAi"));
const OAuthConsent = lazy(() => import("./pages/OAuthConsent"));
import Transactions from "./pages/Transactions";
import ChartOfAccounts from "./pages/ChartOfAccounts";
import JournalEntries from "./pages/JournalEntries";
import FinancialStatements from "./pages/FinancialStatements";
import Banking from "./pages/Banking";
import DepositMatch from "./pages/DepositMatch";
import SalesPosting from "./pages/SalesPosting";
import FinancialIntelligence from "./pages/FinancialIntelligence";
import Scheduling from "./pages/Scheduling";
import Employees from "./pages/Employees";
import EmployeeClock from "./pages/EmployeeClock";
import EmployeePortal from "./pages/EmployeePortal";
import EmployeeTimecard from "./pages/EmployeeTimecard";
import EmployeePin from "./pages/EmployeePin";
import EmployeePay from "./pages/EmployeePay";
import EmployeeSchedule from "./pages/EmployeeSchedule";
import AvailableShiftsPage from "./pages/AvailableShiftsPage";
import PrepRecipesEnhanced from "./pages/PrepRecipesEnhanced";
import TimePunchesManager from "./pages/TimePunchesManager";
import Payroll from "./pages/Payroll";
import Labor from "./pages/Labor";
import PayrollLedger from "./pages/PayrollLedger";
import Commissions from "./pages/Commissions";
import { FeatureGate } from "@/components/subscription";
import Expenses from "./pages/Expenses";
import PrintChecks from "./pages/PrintChecks";
import PurchaseOrders from "./pages/PurchaseOrders";
import PurchaseOrderEditor from "./pages/PurchaseOrderEditor";
import KioskMode from "./pages/KioskMode";
import Tips from "./pages/Tips";
import EmployeeTips from "./pages/EmployeeTips";
import EmployeeMore from "./pages/EmployeeMore";
import Customers from "./pages/Customers";
import Invoices from "./pages/Invoices";
import InvoiceForm from "./pages/InvoiceForm";
import InvoiceDetail from "./pages/InvoiceDetail";
import StripeAccountManagement from "./pages/StripeAccountManagement";
import PayrollCalculationsHelp from "./pages/Help/PayrollCalculations";
import HelpCenter from "./pages/Help/HelpCenter";
import HelpArticle from "./pages/Help/HelpArticle";
import Assets from "./pages/Assets";
import BudgetRunRate from "./pages/BudgetRunRate";
import Reviews from "./pages/Reviews";
import { queryClientConfig } from "@/lib/react-query-config";

const queryClient = new QueryClient(queryClientConfig);

// Layout switcher - chooses between mobile employee layout, desktop layout, or no-chrome
function LayoutSwitcher({ children, noChrome, isMobile }: { children: React.ReactNode; noChrome: boolean; isMobile: boolean }) {
  const { selectedRestaurant } = useRestaurantContext();
  const { viewMode } = useViewMode();
  const isStaff = selectedRestaurant?.role === 'staff';

  if (noChrome) {
    return <div className="min-h-screen bg-background">{children}</div>;
  }

  if ((isStaff || viewMode === 'work') && isMobile) {
    return <MobileLayout>{children}</MobileLayout>;
  }

  return (
    <SidebarProvider defaultOpen={true}>
      <SkipToContent />
      <div className="min-h-screen flex w-full bg-background overflow-x-clip">
        <AppSidebar />
        <div className="flex-1 flex flex-col min-w-0 overflow-x-clip">
          <AppHeader />
          <main id={MAIN_CONTENT_ID} tabIndex={-1} className="flex-1 container px-4 py-4 md:py-6 max-w-full overflow-x-clip scroll-mt-14 focus:outline-none">
            {viewMode === 'work' && (
              <div className="mb-4">
                <PersonalViewBanner variant="desktop" />
              </div>
            )}
            {children}
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}

// Shared by ProtectedRoute (waiting on auth) and StaffRoleChecker (waiting on
// the membership row that carries the role) so the two gates look identical.
function RouteLoadingScreen() {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-background"
      role="status"
      aria-live="polite"
    >
      <div className="text-center">
        <p className="text-xl text-muted-foreground">Loading...</p>
      </div>
    </div>
  );
}

/** The layout stays on the screen while the code of the page loads. */
function LazyPage({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <Suspense
      fallback={
        <div className="p-6 max-w-6xl mx-auto space-y-4" role="status" aria-label="The page loads">
          <Skeleton className="h-10 w-64 rounded-lg" />
          <Skeleton className="h-56 rounded-xl" />
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

// Protected Route Component with staff restrictions
function ProtectedRoute({ children, allowStaff = false, noChrome = false }: { children: React.ReactNode; allowStaff?: boolean; noChrome?: boolean }) {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  const isMobile = useIsMobile();

  if (loading) {
    return <RouteLoadingScreen />;
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  return (
    <RestaurantProvider>
      <ViewModeProvider>
        <StaffRoleChecker allowStaff={allowStaff} currentPath={pathname}>
          <LayoutSwitcher noChrome={noChrome} isMobile={isMobile}>
            {children}
          </LayoutSwitcher>
        </StaffRoleChecker>
      </ViewModeProvider>
    </RestaurantProvider>
  );
}

// Shared prefix-match helper: true if `path` equals or is nested under any
// entry in `prefixes`. Used by both the collaborator work-view gate and the
// staff allow-list gate below so the matching rule can't drift between them.
// Matches on a `/`-boundary so e.g. `/employee/pay` does not also match
// `/employee/payroll-backup`.
const matchesAnyPrefix = (path: string, prefixes: string[]) =>
  prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`));

// Paths staff use for self-service (clock in/out, view their own schedule,
// pay, tips, etc). Shared by the staff gate and the collaborator work-view
// gate below — both grant access to the same nine /employee/* paths.
const EMPLOYEE_SELF_SERVICE_PATHS = [
  '/employee/clock',
  '/employee/portal',
  '/employee/timecard',
  '/employee/pin',
  '/employee/pay',
  '/employee/schedule',
  '/employee/shifts',
  '/employee/tips',
  '/employee/more',
];

// Collaborator route configurations
// Each collaborator role has a landing page and list of allowed paths
export const COLLABORATOR_ROUTES: Record<string, { landing: string; allowed: string[] }> = {
  collaborator_accountant: {
    landing: '/transactions',
    allowed: [
      '/accounting',
      '/transactions',
      '/banking',
      '/banking/sales-posting',
      '/banking/reconcile',
      '/banking/month-close',
      '/expenses',
      '/print-checks',
      '/invoices',
      '/customers',
      '/chart-of-accounts',
      '/journal-entries',
      '/financial-statements',
      '/tax-package',
      '/financial-intelligence',
      '/assets', // Asset management
      '/loans',
      '/payroll', // Read-only for bookkeeping
      '/payroll/books',
      '/employees', // View for payroll context
      '/settings',
      '/help',
      CONNECT_AI_PATH,
    ],
  },
  collaborator_inventory: {
    landing: '/inventory',
    allowed: [
      '/inventory',
      '/inventory-audit',
      '/purchase-orders',
      '/receipt-import',
      '/settings',
      '/help',
      CONNECT_AI_PATH,
    ],
  },
  collaborator_chef: {
    landing: '/recipes',
    allowed: [
      '/recipes',
      '/prep-recipes',
      '/inventory', // View-only for ingredient context
      '/settings',
      '/help',
      CONNECT_AI_PATH,
    ],
  },
  collaborator_operations_manager: {
    landing: '/scheduling',
    allowed: [
      '/scheduling',
      '/time-punches',
      '/tips',
      '/payroll', // read-only labor context
      '/pos-sales',
      // NOTE: '/reports' is intentionally EXCLUDED — Reports.tsx defaults to
      // P&L Trends and exposes P&L Detail (revenue/COGS/labor/margin), which
      // this accounting-excluded external role must not see (Codex P1, PR #596).
      // Mirrors collaborator_inventory, which also holds view:reports but is not
      // routed to /reports.
      '/inventory',
      '/inventory-audit',
      '/purchase-orders',
      '/receipt-import',
      '/recipes',
      '/prep-recipes',
      '/employees', // read-only, scheduling context
      '/settings',
      '/help',
      CONNECT_AI_PATH,
    ],
  },
  // The areas of this role also open /transactions, /assets and the statements.
  // Those pages have buttons that change the books, so they are not here.
  // /tax-package has the reports, the ledger and the history.
  // The connector refuses each of its tools for this role, so CONNECT_AI_PATH is not here.
  collaborator_tax_preparer: {
    landing: '/tax-package',
    allowed: ['/tax-package', '/settings', '/help'],
  },
};

// Role Route Checker Component - handles staff, kiosk, and collaborator routing
// Exported (test-only surface, not a route target) so behaviour can be
// asserted directly instead of via source-text regex — see
// tests/unit/StaffRoleChecker.employeeRoutes.test.tsx.
export function StaffRoleChecker({
  children,
  allowStaff,
  currentPath
}: {
  children: React.ReactNode;
  allowStaff: boolean;
  currentPath: string;
}) {
  const { selectedRestaurant, loading } = useRestaurantContext();
  const { canUseWorkView, isWorkViewResolved } = useViewMode();

  // Every check below reads `selectedRestaurant?.role`, which is undefined
  // while the membership rows are still in flight — so without this the gate
  // falls through to `<>{children}</>` and a kiosk or staff user briefly
  // renders the very page these redirects exist to keep them out of (and
  // fires its queries). Hold until the role is actually known.
  if (loading) {
    return <RouteLoadingScreen />;
  }

  const role = selectedRestaurant?.role;
  const isStaff = role === 'staff';
  const isKiosk = role === 'kiosk';
  const isCollaborator = role?.startsWith('collaborator_');

  // CRITICAL: Kiosk users can ONLY access /kiosk - nothing else
  // This must be checked first before any other logic
  if (isKiosk && currentPath !== '/kiosk') {
    return <Navigate to="/kiosk" replace />;
  }

  // Collaborator routing - redirect to their landing page if not on allowed path.
  // A custom collaborator role has no COLLABORATOR_ROUTES entry, and "no entry"
  // used to mean "no restriction" — it would have reached /team and /banking by
  // URL. Its allow-list is derived from its areas instead, and a collaborator
  // whose role record hasn't arrived derives an empty one, so this fails closed.
  if (isCollaborator && role) {
    // A collaborator who is also an active employee ("work view") reaches the
    // same /employee/* self-service paths staff use, once eligibility has
    // resolved. Non-employee paths, and ineligible collaborators, fall
    // through to the existing allow-list/redirect logic below unchanged.
    const isEmployeeSelfServicePath = matchesAnyPrefix(currentPath, EMPLOYEE_SELF_SERVICE_PATHS);
    if (isEmployeeSelfServicePath) {
      if (!isWorkViewResolved) {
        return <RouteLoadingScreen />;
      }
      if (canUseWorkView) {
        return <>{children}</>;
      }
    }

    const config =
      COLLABORATOR_ROUTES[role] ??
      customCollaboratorRoutes(grantMap(selectedRestaurant?.roleRecord?.role_areas ?? []));
    const isAllowedPath = matchesAnyPrefix(currentPath, config.allowed);
    if (!isAllowedPath) {
      return <Navigate to={config.landing} replace />;
    }
  }

  // Allowed paths for staff users (excludes kiosk - they have their own check above)
  const staffAllowedPaths = [...EMPLOYEE_SELF_SERVICE_PATHS, '/settings'];
  const isStaffAllowedPath = matchesAnyPrefix(currentPath, staffAllowedPaths);

  // If user is staff and trying to access restricted route
  if (isStaff && !allowStaff && !isStaffAllowedPath) {
    return <Navigate to="/employee/schedule" replace />;
  }

  return <>{children}</>;
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <AuthProvider>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <InstallBanner />
          <SpeedInsightsGate />
          <Routes>
            <Route path="/" element={<ProtectedRoute><Index /></ProtectedRoute>} />
            <Route path="/auth" element={<Auth />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/unsubscribe" element={<Unsubscribe />} />
            <Route
              path="/r/:slug"
              element={
                <Suspense
                  fallback={
                    // Same skeletons ReviewPage shows while it fetches, so the
                    // chunk download and the data fetch look like one wait
                    // instead of an empty card that snaps into a skeleton.
                    <div className="theme-counter min-h-screen bg-background flex items-center justify-center p-4">
                      <div className="w-full max-w-md rounded-lg border border-border bg-card px-6 py-8 shadow-sm">
                        <Skeleton className="mx-auto h-14 w-14 rounded-full" />
                        <Skeleton className="mx-auto mt-4 h-5 w-40" />
                        <Skeleton className="mx-auto mt-6 h-10 w-56" />
                      </div>
                    </div>
                  }
                >
                  <ReviewPage />
                </Suspense>
              }
            />
            <Route path="/settings" element={<ProtectedRoute allowStaff={true}><RestaurantSettings /></ProtectedRoute>} />
            <Route path="/team" element={<ProtectedRoute><Team /></ProtectedRoute>} />
            <Route path="/employees" element={<ProtectedRoute><Employees /></ProtectedRoute>} />
          <Route path="/integrations" element={<ProtectedRoute><Integrations /></ProtectedRoute>} />
          <Route path={CONNECT_AI_PATH} element={<ProtectedRoute><LazyPage><ConnectAi /></LazyPage></ProtectedRoute>} />
          <Route path="/recipes" element={<ProtectedRoute><Recipes /></ProtectedRoute>} />
          <Route path="/prep-recipes" element={<ProtectedRoute><PrepRecipesEnhanced /></ProtectedRoute>} />
          <Route path="/pos-sales" element={<ProtectedRoute><POSSales /></ProtectedRoute>} />
          <Route
            path="/goals"
            element={
              <ProtectedRoute>
                <Suspense
                  fallback={
                    <div className="p-6 max-w-6xl mx-auto space-y-4">
                      <Skeleton className="h-10 w-64 rounded-lg" />
                      <Skeleton className="h-40 rounded-xl" />
                    </div>
                  }
                >
                  <Goals />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route path="/reports" element={<ProtectedRoute><Reports /></ProtectedRoute>} />
          <Route path="/inventory" element={<ProtectedRoute><Inventory /></ProtectedRoute>} />
          <Route path="/inventory-audit" element={<ProtectedRoute><InventoryAudit /></ProtectedRoute>} />
          <Route path="/receipt-import" element={<ProtectedRoute><ReceiptImport /></ProtectedRoute>} />
            <Route path="/purchase-orders" element={<ProtectedRoute><PurchaseOrders /></ProtectedRoute>} />
            <Route path="/purchase-orders/:id" element={<ProtectedRoute><PurchaseOrderEditor /></ProtectedRoute>} />
          <Route path="/scheduling" element={<ProtectedRoute><Scheduling /></ProtectedRoute>} />
          <Route path="/employee/clock" element={<ProtectedRoute allowStaff={true}><EmployeeClock /></ProtectedRoute>} />
          <Route path="/employee/portal" element={<ProtectedRoute allowStaff={true}><EmployeePortal /></ProtectedRoute>} />
          <Route path="/employee/timecard" element={<ProtectedRoute allowStaff={true}><EmployeeTimecard /></ProtectedRoute>} />
          <Route path="/employee/pin" element={<ProtectedRoute allowStaff={true}><EmployeePin /></ProtectedRoute>} />
          <Route path="/employee/pay" element={<ProtectedRoute allowStaff={true}><EmployeePay /></ProtectedRoute>} />
          <Route path="/employee/schedule" element={<ProtectedRoute allowStaff={true}><EmployeeSchedule /></ProtectedRoute>} />
          <Route path="/employee/shifts" element={<ProtectedRoute allowStaff={true}><AvailableShiftsPage /></ProtectedRoute>} />
          <Route path="/kiosk" element={<ProtectedRoute allowStaff={true} noChrome={true}><KioskMode /></ProtectedRoute>} />
          <Route path="/time-punches" element={<ProtectedRoute><TimePunchesManager /></ProtectedRoute>} />
          <Route path="/payroll" element={<ProtectedRoute><Payroll /></ProtectedRoute>} />
          <Route path="/payroll/books" element={<ProtectedRoute><FeatureGate featureKey="payroll"><PayrollLedger /></FeatureGate></ProtectedRoute>} />
          <Route path="/payroll/commissions" element={<ProtectedRoute><FeatureGate featureKey="payroll"><Commissions /></FeatureGate></ProtectedRoute>} />
          <Route path="/labor" element={<ProtectedRoute><Labor /></ProtectedRoute>} />
          <Route path="/tips" element={<ProtectedRoute><Tips /></ProtectedRoute>} />
          <Route path="/employee/tips" element={<ProtectedRoute allowStaff={true}><EmployeeTips /></ProtectedRoute>} />
          <Route path="/employee/more" element={<ProtectedRoute allowStaff={true}><EmployeeMore /></ProtectedRoute>} />
          <Route path="/customers" element={<ProtectedRoute><Customers /></ProtectedRoute>} />
          <Route path="/invoices" element={<ProtectedRoute><Invoices /></ProtectedRoute>} />
          <Route path="/invoices/new" element={<ProtectedRoute><InvoiceForm /></ProtectedRoute>} />
          <Route path="/invoices/:id" element={<ProtectedRoute><InvoiceDetail /></ProtectedRoute>} />
          <Route path="/invoices/:id/edit" element={<ProtectedRoute><InvoiceForm /></ProtectedRoute>} />
          <Route path="/stripe-account" element={<ProtectedRoute><StripeAccountManagement /></ProtectedRoute>} />
          <Route path="/banking" element={<ProtectedRoute><Banking /></ProtectedRoute>} />
          <Route path="/banking/deposit-match" element={<ProtectedRoute><DepositMatch /></ProtectedRoute>} />
          <Route path="/banking/sales-posting" element={<ProtectedRoute><SalesPosting /></ProtectedRoute>} />
          <Route path="/expenses" element={<ProtectedRoute><Expenses /></ProtectedRoute>} />
          <Route path="/print-checks" element={<ProtectedRoute><PrintChecks /></ProtectedRoute>} />
          <Route path="/financial-intelligence" element={<ProtectedRoute><FinancialIntelligence /></ProtectedRoute>} />
          <Route path="/banking/reconcile" element={<ProtectedRoute><LazyPage><Reconcile /></LazyPage></ProtectedRoute>} />
          <Route path="/banking/month-close" element={<ProtectedRoute><LazyPage><MonthClose /></LazyPage></ProtectedRoute>} />
          <Route path="/accounting" element={<ProtectedRoute><LazyPage><Accounting /></LazyPage></ProtectedRoute>} />
          <Route path="/accounting/banks" element={<Navigate to="/banking" replace />} />
          <Route path="/loans" element={<ProtectedRoute><LazyPage><Loans /></LazyPage></ProtectedRoute>} />
          <Route path="/transactions" element={<ProtectedRoute><Transactions /></ProtectedRoute>} />
          <Route path="/chart-of-accounts" element={<ProtectedRoute><ChartOfAccounts /></ProtectedRoute>} />
          <Route path="/journal-entries" element={<ProtectedRoute><JournalEntries /></ProtectedRoute>} />
          <Route path="/financial-statements" element={<ProtectedRoute><FinancialStatements /></ProtectedRoute>} />
          <Route
            path="/tax-package"
            element={
              <ProtectedRoute>
                <Suspense
                  fallback={
                    <div className="p-6 max-w-6xl mx-auto space-y-4">
                      <Skeleton className="h-10 w-64 rounded-lg" />
                      <Skeleton className="h-40 rounded-xl" />
                    </div>
                  }
                >
                  <TaxPackage />
                </Suspense>
              </ProtectedRoute>
            }
          />
            <Route path="/assets" element={<ProtectedRoute><Assets /></ProtectedRoute>} />
            <Route path="/budget" element={<ProtectedRoute><BudgetRunRate /></ProtectedRoute>} />
            <Route path="/reviews" element={<ProtectedRoute><Reviews /></ProtectedRoute>} />
            <Route
              path="/returning-guests"
              element={
                <ProtectedRoute>
                  <Suspense
                    fallback={
                      <div className="p-6 max-w-6xl mx-auto space-y-4">
                        <Skeleton className="h-10 w-64 rounded-lg" />
                        <Skeleton className="h-56 rounded-xl" />
                      </div>
                    }
                  >
                    <ReturningGuests />
                  </Suspense>
                </ProtectedRoute>
              }
            />
            <Route path="/help" element={<ProtectedRoute allowStaff={true}><HelpCenter /></ProtectedRoute>} />
            <Route path="/help/payroll-calculations" element={<ProtectedRoute allowStaff={true}><PayrollCalculationsHelp /></ProtectedRoute>} />
            <Route path="/help/:slug" element={<ProtectedRoute allowStaff={true}><HelpArticle /></ProtectedRoute>} />
            <Route path="/square/callback" element={<SquareCallback />} />
            <Route path="/clover/callback" element={<CloverCallback />} />
            <Route path="/toast/callback" element={<ToastCallback />} />
            <Route path="/accept-invitation" element={<AcceptInvitation />} />
            {/* OAuth 2.1 consent for the Claude connector. Public: the page
                sends a signed-out user to /auth and back. */}
            <Route
              path="/oauth/consent"
              element={
                <Suspense
                  fallback={
                    <div className="min-h-screen bg-background flex items-center justify-center px-4 py-8">
                      <div className="w-full max-w-md rounded-xl border border-border/40 bg-background px-6 py-6 space-y-4">
                        <Skeleton className="h-10 w-10 rounded-xl" />
                        <Skeleton className="h-5 w-3/4" />
                        <Skeleton className="h-24 w-full rounded-xl" />
                      </div>
                    </div>
                  }
                >
                  <OAuthConsent />
                </Suspense>
              }
            />
            {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </TooltipProvider>
    </AuthProvider>
  </QueryClientProvider>
);

export default App;
