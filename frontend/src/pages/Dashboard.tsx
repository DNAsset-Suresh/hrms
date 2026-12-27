import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Card, ErrorState, Loading } from '../components/ui';
import { PunchCard } from '../features/attendance/PunchCard';
import {
  AnimatedCount,
  AnimatedPair,
  AttendanceRing,
  QuickActionsCard,
  StatCardGrid,
  type QuickActionItem,
  type StatItem,
} from '../features/dashboard/DashboardWidgets';
import { useDashboardData } from '../features/dashboard/useDashboardData';
import { AssignedInterviewsPanel } from '../features/recruitment/AssignedInterviewsPanel';
import { useMe } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { fdate, todayFormattedIST } from '../services/format';
import {
  BarChart3Icon,
  BriefcaseIcon,
  CalendarDaysIcon,
  CalendarIcon,
  CalendarPlusIcon,
  CheckCircle2Icon,
  ClockIcon,
  FileTextIcon,
  LogOutIcon,
  SparklesIcon,
  TrendingUpIcon,
  UserCircleIcon,
  UserPlusIcon,
  UsersIcon,
  WalletIcon,
} from '../components/Icons';

export function Dashboard() {
  const me = useMe();
  const { t } = useI18n();
  const { isLoading, error, snapshot } = useDashboardData(me);

  useEffect(() => {
    document.title = 'Dashboard · DNAsset HRMS';
  }, []);

  const role = me.user.role;
  const quickActions: QuickActionItem[] =
    role === 'hr'
      ? [
          { key: 'add', label: 'Add Employee', desc: 'Onboard a new team member', to: '/employees?add=1', icon: <UserPlusIcon size={17} /> },
          { key: 'att', label: 'Mark Attendance', desc: 'Check in or view daily register', to: '/attendance', icon: <ClockIcon size={17} /> },
          { key: 'app', label: 'Approvals Queue', desc: 'Review pending requests', to: '/approvals', icon: <CheckCircle2Icon size={17} /> },
          { key: 'pay', label: 'Run Payroll', desc: 'Calculate & lock monthly pay', to: '/payroll', icon: <WalletIcon size={17} /> },
          { key: 'leave', label: 'Apply Leave', desc: 'Submit or manage leave requests', to: '/leave?apply=1', icon: <CalendarPlusIcon size={17} /> },
          { key: 'rep', label: 'View Reports', desc: 'Workforce, rollups & exports', to: '/analytics', icon: <BarChart3Icon size={17} /> },
        ]
      : role === 'manager'
        ? [
            { key: 'emp', label: 'Team Directory', desc: 'View your direct reports', to: '/employees/profiles', icon: <UsersIcon size={17} /> },
            { key: 'att', label: 'Mark Attendance', desc: 'Check in or view team register', to: '/attendance', icon: <ClockIcon size={17} /> },
            { key: 'leave', label: 'Apply Leave', desc: 'Request or review team leave', to: '/leave?apply=1', icon: <CalendarPlusIcon size={17} /> },
            { key: 'rep', label: 'Team Reports', desc: 'Attendance, leave & reviews', to: '/team-reports', icon: <BarChart3Icon size={17} /> },
          ]
        : [
            { key: 'me', label: 'My Workspace', desc: 'Profile, contacts & leave balances', to: '/me', icon: <UserCircleIcon size={17} /> },
            { key: 'att', label: 'Mark Attendance', desc: 'Check in or request regularisation', to: '/attendance', icon: <ClockIcon size={17} /> },
            { key: 'leave', label: 'Apply Leave', desc: 'Submit a time-off request', to: '/leave?apply=1', icon: <CalendarPlusIcon size={17} /> },
            { key: 'pay', label: 'My Payslips', desc: 'Download monthly payslips', to: '/payroll', icon: <WalletIcon size={17} /> },
          ];

  const stats: StatItem[] = [
    ...(role !== 'employee'
      ? [{
          key: 'headcount',
          label: role === 'hr' ? 'Employees' : 'Direct Reports',
          value: <AnimatedCount value={snapshot.headcount} />,
          icon: <UsersIcon size={18} />,
          tone: 'gold' as const,
          to: '/employees',
        }]
      : []),
    {
      key: 'attendance',
      label: 'Attendance Today',
      value: <AnimatedPair a={snapshot.punchedInToday} b={snapshot.headcount} />,
      icon: <AttendanceRing done={snapshot.punchedInToday} total={snapshot.headcount} />,
      rawIcon: true,
      tone: 'good',
      to: '/attendance',
    },
    ...(role !== 'employee'
      ? [{
          key: 'approvals',
          label: 'Pending Approvals',
          value: <AnimatedCount value={snapshot.pendingApprovalsTotal} />,
          icon: <CheckCircle2Icon size={18} />,
          tone: 'warn' as const,
          to: '/approvals',
          pulse: snapshot.pendingApprovalsTotal > 0,
        }]
      : []),
    {
      key: 'leave',
      label: 'On Leave Today',
      value: <AnimatedCount value={snapshot.onLeaveTodayCount} />,
      icon: <CalendarIcon size={18} />,
      tone: 'info',
      to: '/leave',
    },
    {
      key: 'sops',
      label: 'Pending SOPs',
      value: <AnimatedCount value={snapshot.pendingSopCount} />,
      icon: <FileTextIcon size={18} />,
      tone: 'warn',
      to: '/performance',
      pulse: snapshot.pendingSopCount > 0,
    },
    ...(role === 'hr'
      ? [
          {
            key: 'positions',
            label: 'Open Requisitions',
            value: <AnimatedCount value={snapshot.openRequisitionsCount} />,
            icon: <BriefcaseIcon size={18} />,
            tone: 'gold' as const,
            to: '/recruitment',
          },
          {
            key: 'joiners',
            label: 'Joiners This Month',
            value: <AnimatedCount value={snapshot.joinersThisMonth} />,
            icon: <TrendingUpIcon size={18} />,
            tone: 'good' as const,
            to: '/analytics',
          },
          {
            key: 'notice',
            label: 'Notice Period',
            value: <AnimatedCount value={snapshot.noticeEmployees.length} />,
            icon: <LogOutIcon size={18} />,
            tone: 'warn' as const,
            to: '/offboarding',
            warn: snapshot.noticeEmployees.length > 0,
          },
        ]
      : []),
  ];

  return (
    <div className="dash-wrap">
      <div className="dash-top-row">
        <div className="dash-top-title">
          <h1>{t('dash.title', 'Dashboard')}</h1>
        </div>
        <div className="welcome-date" title="Current date in Asia/Kolkata (IST)">
          <CalendarDaysIcon size={15} />
          <span>{todayFormattedIST()}</span>
        </div>
      </div>

      {isLoading ? (
        <Loading skeleton />
      ) : error ? (
        <ErrorState error={error} />
      ) : (
        <>
          <StatCardGrid stats={stats} />

          <section className="dash-panels" aria-label="Quick navigation">
            <div className="dash-card">
              <div className="dash-card-h">
                <span className="dash-card-title">
                  <SparklesIcon size={18} />
                  <span>Quick Actions</span>
                </span>
              </div>
              <QuickActionsCard items={quickActions} />
            </div>
          </section>

          <section className="dash-subgrid" aria-label="Operations">
            {me.employee && <PunchCard />}
            {snapshot.latestPayslip && (
              <Card title="Latest payslip" actions={<Link className="btn sm" to="/payroll">Open payroll</Link>}>
                <p>Published {fdate(snapshot.latestPayslip.published_at)}</p>
              </Card>
            )}
            {snapshot.noticeEmployees.length > 0 && (
              <Card title="Serving notice" actions={<Link className="btn sm" to="/offboarding">Offboarding</Link>}>
                <div className="list">
                  {snapshot.noticeEmployees.map((e) => (
                    <div key={e.code}>
                      <span>{e.name} <span className="muted sm">{e.code}</span></span>
                      <span className="sm">{e.lwd ? `Last day ${fdate(e.lwd)}` : 'Active notice'}</span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
            {role === 'hr' && (snapshot.pendingChangeCount > 0 || snapshot.pendingRegCount > 0 || snapshot.probationAlerts.length > 0) && (
              <Card title="HR Operations Alerts" actions={<Link className="btn sm" to="/approvals">Review</Link>}>
                <div className="list">
                  {snapshot.pendingChangeCount > 0 && (
                    <div>
                      <span>Profile Change Requests</span>
                      <Link className="sm" to="/approvals">{snapshot.pendingChangeCount} pending</Link>
                    </div>
                  )}
                  {snapshot.pendingRegCount > 0 && (
                    <div>
                      <span>Pending Regularisations</span>
                      <Link className="sm" to="/approvals">{snapshot.pendingRegCount} pending</Link>
                    </div>
                  )}
                  {snapshot.probationAlerts.slice(0, 3).map((p) => (
                    <div key={p.employee_id}>
                      <span>Probation ({p.window_stage}): {p.employee_number}</span>
                      <span className="sm">{fdate(p.probation_end_date)}</span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
            {role !== 'employee' && <AssignedInterviewsPanel hideWhenEmpty />}
          </section>
        </>
      )}
    </div>
  );
}
