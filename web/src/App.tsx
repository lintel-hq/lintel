import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation, type RouteObject } from 'react-router';
import { api, ApiProblem, setSessionInvalidHandler } from './api/client';
import type { Role } from './api/types';
import { Loading, ToastHost, TooltipProvider } from './components/ui';
import { NotAllowedPage, NotFoundPage, RouteErrorPage } from './pages/Errors';
import { useSession } from './session/session';
import { AppShell } from './shell/AppShell';
import { homeFor } from './shell/nav';

const AccountPage = lazy(() => import('./pages/Account').then(m => ({ default: m.AccountPage })));
const AdminAccessPage = lazy(() => import('./pages/AdminAccess').then(m => ({ default: m.AdminAccessPage })));
const BillDetailPage = lazy(() => import('./pages/BillDetail').then(m => ({ default: m.BillDetailPage })));
const BillingRunsPage = lazy(() => import('./pages/BillingRuns').then(m => ({ default: m.BillingRunsPage })));
const BillsPage = lazy(() => import('./pages/Bills').then(m => ({ default: m.BillsPage })));
const DashboardPage = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.DashboardPage })));
const StayDetailPage = lazy(() => import('./pages/Stays').then(m => ({ default: m.StayDetailPage })));
const StaysPage = lazy(() => import('./pages/Stays').then(m => ({ default: m.StaysPage })));
const DamageReportDetailPage = lazy(() => import('./pages/DamageReportDetail').then(m => ({ default: m.DamageReportDetailPage })));
const DamageReportsPage = lazy(() => import('./pages/DamageReports').then(m => ({ default: m.DamageReportsPage })));
const DepositPage = lazy(() => import('./pages/Deposit').then(m => ({ default: m.DepositPage })));
const InspectionDetailPage = lazy(() => import('./pages/InspectionDetail').then(m => ({ default: m.InspectionDetailPage })));
const InspectionsPage = lazy(() => import('./pages/Inspections').then(m => ({ default: m.InspectionsPage })));
const MaintenanceSchedulesPage = lazy(() => import('./pages/Maintenance').then(m => ({ default: m.MaintenanceSchedulesPage })));
const MaintenanceTasksPage = lazy(() => import('./pages/Maintenance').then(m => ({ default: m.MaintenanceTasksPage })));
const OccupancyPage = lazy(() => import('./pages/Occupancy').then(m => ({ default: m.OccupancyPage })));
const TenantPaymentsPage = lazy(() => import('./pages/Payments').then(m => ({ default: m.TenantPaymentsPage })));
const PropertiesPage = lazy(() => import('./pages/Properties').then(m => ({ default: m.PropertiesPage })));
const ReceiptPrintPage = lazy(() => import('./pages/Print').then(m => ({ default: m.ReceiptPrintPage })));
const StatementPrintPage = lazy(() => import('./pages/Print').then(m => ({ default: m.StatementPrintPage })));
const PropertyDetailPage = lazy(() => import('./pages/PropertyDetail').then(m => ({ default: m.PropertyDetailPage })));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword').then(m => ({ default: m.ForgotPassword })));
const SignIn = lazy(() => import('./pages/SignIn').then(m => ({ default: m.SignIn })));
const SignUp = lazy(() => import('./pages/SignUp').then(m => ({ default: m.SignUp })));
const StatementDetailPage = lazy(() => import('./pages/Statements').then(m => ({ default: m.StatementDetailPage })));
const StatementsPage = lazy(() => import('./pages/Statements').then(m => ({ default: m.StatementsPage })));
const UnitDetailPage = lazy(() => import('./pages/UnitDetail').then(m => ({ default: m.UnitDetailPage })));

function page(element: ReactNode) {
  return <Suspense fallback={<Loading label="Loading page" />}>{element}</Suspense>;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Problems are answers, not flaky transport: never retry a 4xx.
      retry: (count, error) => !(error instanceof ApiProblem && error.status >= 400 && error.status < 500) && count < 1,
    },
  },
});

/** Resolve the session once from GET /v1/auth/me (cookie + fresh CSRF token). */
function SessionGate({ children }: { children: ReactNode }) {
  const { status, signedIn, signedOut } = useSession();
  useEffect(() => {
    setSessionInvalidHandler(() => {
      queryClient.clear();
      signedOut();
    });
    if (status !== 'unknown') return;
    api.get('/v1/auth/me', 'Me').then(signedIn, () => signedOut());
  }, [status, signedIn, signedOut]);
  if (status === 'unknown') return <Loading label="Checking your session" />;
  return <>{children}</>;
}

/** A signed-in page: inside the app shell, or bare for the print views (the paper carries only the document). */
function RequireSession({ bare = false }: { bare?: boolean }) {
  const status = useSession(s => s.status);
  const location = useLocation();
  if (status !== 'signed-in') {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/sign-in?next=${next}`} replace />;
  }
  return bare ? <Outlet /> : <AppShell />;
}

function RequireRole({ roles }: { roles: Role[] }) {
  const role = useSession(s => s.me?.user.role);
  if (!role || !roles.includes(role)) return <NotAllowedPage />;
  return <Outlet />;
}

function Home() {
  const role = useSession(s => s.me?.user.role);
  return <Navigate to={role ? homeFor(role) : '/sign-in'} replace />;
}

const STAFF: Role[] = ['admin', 'landlord'];

export const appRoutes: RouteObject[] = [
  { path: '/sign-in', element: page(<SignIn />), errorElement: <RouteErrorPage standalone /> },
  { path: '/sign-up', element: page(<SignUp />), errorElement: <RouteErrorPage standalone /> },
  { path: '/forgot-password', element: page(<ForgotPassword />), errorElement: <RouteErrorPage standalone /> },
  {
    element: <RequireSession bare />,
    errorElement: <RouteErrorPage standalone />,
    children: [
      {
        element: <RequireRole roles={STAFF} />,
        children: [
          { path: 'bills/:billNumber/print', element: page(<StatementPrintPage viewer="staff" />) },
          { path: 'bills/:billNumber/receipts/:reference', element: page(<ReceiptPrintPage />) },
        ],
      },
      {
        element: <RequireRole roles={['tenant']} />,
        children: [
          { path: 'statements/:billNumber/print', element: page(<StatementPrintPage viewer="tenant" />) },
          { path: 'payments/:billNumber/receipts/:reference', element: page(<ReceiptPrintPage viewer="tenant" />) },
        ],
      },
    ],
  },
  {
    element: <RequireSession />,
    errorElement: <RouteErrorPage standalone />,
    children: [
      {
        element: <Outlet />,
        errorElement: <RouteErrorPage />,
        children: [
          { index: true, element: <Home /> },
          { path: 'account', element: page(<AccountPage />) },
          { path: 'damage-reports', element: page(<DamageReportsPage />) },
          {
            element: <RequireRole roles={STAFF} />,
            children: [
              { path: 'dashboard', element: page(<DashboardPage />) },
              { path: 'properties', element: page(<PropertiesPage />) },
              { path: 'properties/:propertyCode', element: page(<PropertyDetailPage />) },
              { path: 'units/:unitCode', element: page(<UnitDetailPage />) },
              { path: 'occupancy', element: page(<OccupancyPage />) },
              { path: 'bills', element: page(<BillsPage />) },
              { path: 'bills/:billNumber', element: page(<BillDetailPage />) },
              { path: 'billing-runs', element: page(<BillingRunsPage />) },
              { path: 'stays', element: page(<StaysPage />) },
              { path: 'stays/:tenancyCode', element: page(<StayDetailPage />) },
              { path: 'stays/:tenancyCode/deposit', element: page(<DepositPage />) },
              { path: 'inspections', element: page(<InspectionsPage />) },
              { path: 'inspections/:inspectionCode', element: page(<InspectionDetailPage />) },
              { path: 'damage-reports/:reportCode', element: page(<DamageReportDetailPage />) },
              { path: 'maintenance', element: page(<MaintenanceTasksPage />) },
              { path: 'maintenance/schedules', element: page(<MaintenanceSchedulesPage />) },
            ],
          },
          {
            element: <RequireRole roles={['admin']} />,
            children: [
              { path: 'admin', element: page(<AdminAccessPage />) },
            ],
          },
          {
            element: <RequireRole roles={['tenant']} />,
            children: [
              { path: 'statements', element: page(<StatementsPage />) },
              { path: 'statements/:billNumber', element: page(<StatementDetailPage />) },
              { path: 'payments', element: page(<TenantPaymentsPage />) },
            ],
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

const router = createBrowserRouter(appRoutes);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ToastHost>
          <SessionGate>
            <RouterProvider router={router} />
          </SessionGate>
        </ToastHost>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
