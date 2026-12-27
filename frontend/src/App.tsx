import { lazy, Suspense, type ComponentType, type JSX } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { canViewNav, NAV } from './components/layout/navConfig';
import { Loading } from './components/ui';
import { useAuth, useMe } from './hooks/auth';
import { Login, SetupPassword } from './pages/Login';

const lazyPage = <T extends Record<string, unknown>>(loader: () => Promise<T>, name: keyof T) =>
  lazy(() => loader().then((mod) => ({ default: mod[name] as ComponentType })));

const Dashboard = lazyPage(() => import('./pages/Dashboard'), 'Dashboard');
const MyWorkspace = lazyPage(() => import('./pages/MyWorkspace'), 'MyWorkspace');
const Approvals = lazyPage(() => import('./pages/Approvals'), 'Approvals');
const AiAssistant = lazyPage(() => import('./pages/AiAssistant'), 'AiAssistant');
const Analytics = lazyPage(() => import('./pages/Analytics'), 'Analytics');
const TeamReports = lazyPage(() => import('./pages/TeamReports'), 'TeamReports');
const Planning = lazyPage(() => import('./pages/Planning'), 'Planning');
const Recruitment = lazyPage(() => import('./pages/Recruitment'), 'Recruitment');
const Interviews = lazyPage(() => import('./pages/Interviews'), 'Interviews');
const Onboarding = lazyPage(() => import('./pages/Onboarding'), 'Onboarding');
const Employees = lazyPage(() => import('./pages/Employees'), 'Employees');
const EmployeeProfiles = lazyPage(() => import('./pages/EmployeeProfiles'), 'EmployeeProfiles');
const GovernancePolicy = lazyPage(() => import('./pages/GovernancePolicy'), 'GovernancePolicy');
const OrgChart = lazyPage(() => import('./pages/OrgChart'), 'OrgChart');
const Attendance = lazyPage(() => import('./pages/Attendance'), 'Attendance');
const WorkLocations = lazyPage(() => import('./pages/WorkLocations'), 'WorkLocations');
const Leave = lazyPage(() => import('./pages/Leave'), 'Leave');
const Payroll = lazyPage(() => import('./pages/Payroll'), 'Payroll');
const PayslipPage = lazyPage(() => import('./pages/Payroll'), 'PayslipPage');
const Compliance = lazyPage(() => import('./pages/Compliance'), 'Compliance');
const Compensation = lazyPage(() => import('./pages/Compensation'), 'Compensation');
const Expenses = lazyPage(() => import('./pages/Expenses'), 'Expenses');
const Performance = lazyPage(() => import('./pages/Performance'), 'Performance');
const Learning = lazyPage(() => import('./pages/Learning'), 'Learning');
const Cases = lazyPage(() => import('./pages/Cases'), 'Cases');
const CrmsAccess = lazyPage(() => import('./pages/CrmsAccess'), 'CrmsAccess');
const Assets = lazyPage(() => import('./pages/Assets'), 'Assets');
const Offboarding = lazyPage(() => import('./pages/Offboarding'), 'Offboarding');
const Audit = lazyPage(() => import('./pages/Audit'), 'Audit');
const Settings = lazyPage(() => import('./pages/Settings'), 'Settings');
const Help = lazyPage(() => import('./pages/Help'), 'Help');
const Notifications = lazyPage(() => import('./pages/Notifications'), 'Notifications');
const Tasks = lazyPage(() => import('./pages/Tasks'), 'Tasks');
const WorkReports = lazyPage(() => import('./pages/WorkReports'), 'WorkReports');

function Protected() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="login-wrap"><Loading /></div>;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <Layout />;
}

/** Shows a clear message for screens outside the user's role. The API still enforces access on every request. */
function Gate({ path, children }: { readonly path: string; readonly children: JSX.Element }) {
  const me = useMe();
  const item = NAV.find((n) => n[0] === path);
  const allowedRoles = item && item.length > 1 ? item[2] : undefined;
  if (allowedRoles && !allowedRoles.includes(me.user.role)) {
    const labels = allowedRoles.map((r) => ({ hr: 'HR admins', manager: 'managers', employee: 'employees' })[r]);
    return (
      <div className="alert warn" role="alert">
        <b>Not available for your role</b>
        <span>This screen is for {labels.join(' and ')}.</span>
      </div>
    );
  }
  if (!canViewNav(me, path)) {
    return (
      <div className="alert warn" role="alert">
        <b>Access restricted</b>
        <span>Your account does not have view permission for this module.</span>
      </div>
    );
  }
  return children;
}

function NotFound() {
  return (
    <div className="empty">
      Page not found. <a href="/">Go to the dashboard</a>.
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary title="Application error" message="Unable to render this page. Please reload or sign in again.">
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/setup-password" element={<SetupPassword />} />
          <Route element={<Protected />}>
            <Route index element={<Dashboard />} />
            <Route path="me" element={<Gate path="/me"><MyWorkspace /></Gate>} />
            <Route path="approvals" element={<Gate path="/approvals"><Approvals /></Gate>} />
            <Route path="analytics" element={<Gate path="/analytics"><Analytics /></Gate>} />
            <Route path="team-reports" element={<Gate path="/team-reports"><TeamReports /></Gate>} />
            <Route path="planning" element={<Gate path="/planning"><Planning /></Gate>} />
            <Route path="recruitment" element={<Gate path="/recruitment"><Recruitment /></Gate>} />
            <Route path="interviews" element={<Gate path="/interviews"><Interviews /></Gate>} />
            <Route path="onboarding" element={<Gate path="/onboarding"><Onboarding /></Gate>} />
            <Route path="onboarding/:employeeId" element={<Gate path="/onboarding"><Onboarding /></Gate>} />
            <Route path="employees" element={<Gate path="/employees"><Employees /></Gate>} />
            <Route path="employees/profiles" element={<Gate path="/employees/profiles"><EmployeeProfiles /></Gate>} />
            <Route path="employees/profiles/:id" element={<Gate path="/employees/profiles"><EmployeeProfiles /></Gate>} />
            <Route path="org-chart" element={<Gate path="/org-chart"><OrgChart /></Gate>} />
            <Route path="governance" element={<Gate path="/governance"><GovernancePolicy /></Gate>} />
            <Route path="crms-access" element={<Gate path="/crms-access"><CrmsAccess /></Gate>} />
            <Route path="ai-assistant" element={<Gate path="/ai-assistant"><AiAssistant /></Gate>} />
            <Route path="attendance" element={<Gate path="/attendance"><Attendance /></Gate>} />
            <Route path="work-locations" element={<Gate path="/work-locations"><WorkLocations /></Gate>} />
            <Route path="leave" element={<Gate path="/leave"><Leave /></Gate>} />
            <Route path="payroll" element={<Gate path="/payroll"><Payroll /></Gate>} />
            <Route path="payroll/payslip/:id" element={<PayslipPage />} />
            <Route path="compliance" element={<Gate path="/compliance"><Compliance /></Gate>} />
            <Route path="compensation" element={<Gate path="/compensation"><Compensation /></Gate>} />
            <Route path="expenses" element={<Gate path="/expenses"><Expenses /></Gate>} />
            <Route path="performance" element={<Gate path="/performance"><Performance /></Gate>} />
            <Route path="learning" element={<Gate path="/learning"><Learning /></Gate>} />
            <Route path="cases" element={<Gate path="/cases"><Cases /></Gate>} />
            <Route path="assets" element={<Gate path="/assets"><Assets /></Gate>} />
            <Route path="offboarding" element={<Gate path="/offboarding"><Offboarding /></Gate>} />
            <Route path="audit" element={<Gate path="/audit"><Audit /></Gate>} />
            <Route path="settings" element={<Gate path="/settings"><Settings /></Gate>} />
            <Route path="help" element={<Gate path="/help"><Help /></Gate>} />
            <Route path="help/:scenarioId" element={<Gate path="/help"><Help /></Gate>} />
            <Route path="notifications" element={<Gate path="/notifications"><Notifications /></Gate>} />
            <Route path="tasks" element={<Gate path="/tasks"><Tasks /></Gate>} />
            <Route path="tasks/:id" element={<Gate path="/tasks"><Tasks /></Gate>} />
            <Route path="work-reports" element={<Gate path="/work-reports"><WorkReports /></Gate>} />
            <Route path="work-reports/:id" element={<Gate path="/work-reports"><WorkReports /></Gate>} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
