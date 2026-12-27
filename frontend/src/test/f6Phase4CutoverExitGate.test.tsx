import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { Approvals } from '../pages/Approvals';
import { Assets } from '../pages/Assets';
import { Cases } from '../pages/Cases';
import { Dashboard } from '../pages/Dashboard';
import { Help } from '../pages/Help';
import { Learning } from '../pages/Learning';
import { Performance } from '../pages/Performance';
import { Tasks } from '../pages/Tasks';
import { WorkReports } from '../pages/WorkReports';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const USER_ID = '00000000-0000-0000-0000-000000000099';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['org.configure', 'employee.view', 'performance.view', 'onboarding.manage'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 1,
  csrf_token: 'csrf-f6-p4',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Human Resources',
    designation_title: 'Lead',
    employee_status: 'ACTIVE',
    branch_id: BRANCH_ID,
  },
};

function AuthShell({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <AuthGate>{children}</AuthGate>
    </AuthProvider>
  );
}

function AuthGate({ children }: { readonly children: React.ReactNode }) {
  const { me, loading } = useAuth();
  if (loading || !me) return <div>Loading session…</div>;
  return <>{children}</>;
}

function TamilHeadingsHarness() {
  const { setLang } = useI18n();
  return (
    <>
      <button type="button" onClick={() => setLang('ta')}>
        Switch Tamil
      </button>
      <Dashboard />
      <Performance />
      <Approvals />
      <Help />
    </>
  );
}

describe('F6 Phase 4 — Legacy Boundary Retirement, FastAPI Help & Bilingual Exit Gate', () => {
  beforeEach(() => {
    localStorage.clear();
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/employees', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/records', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json([])),
      http.get('/api/v1/leave/requests', () => HttpResponse.json([])),
      http.get('/api/v1/employees/change-requests', () => HttpResponse.json([])),
      http.get('/api/v1/talent/requisitions', () => HttpResponse.json([])),
      http.get('/api/v1/lifecycle/events', () => HttpResponse.json([])),
      http.get('/api/v1/onboarding/probation/alerts', () => HttpResponse.json([])),
      http.get('/api/v1/onboarding/checklists', () => HttpResponse.json([])),
      http.get('/api/v1/performance/sops/pending', () => HttpResponse.json([])),
      http.get('/api/v1/performance/kpis', () => HttpResponse.json([])),
      http.get('/api/v1/performance/reviews', () => HttpResponse.json([])),
      http.get('/api/v1/governance/role-mappings', () => HttpResponse.json([])),
      http.get('/api/v1/payroll/payslips/me', () => HttpResponse.json([])),
      http.get('/api/v1/talent/interviews', () => HttpResponse.json([])),
      http.get('/api/v1/talent/applications', () => HttpResponse.json([])),
      http.get('/api/v1/talent/candidates', () => HttpResponse.json([])),
    );
  });

  it('renders Tasks, WorkReports, Cases, Assets & Learning without legacy Express calls and passes axe', async () => {
    const pages = [
      { el: <Tasks />, text: /Onboarding Checklists/i },
      { el: <WorkReports />, text: /Team Reports/i },
      { el: <Cases />, text: /Governance|Audit/i },
      { el: <Assets />, text: /Offboarding/i },
      { el: <Learning />, text: /SOP/i },
    ];

    for (const p of pages) {
      const rendered = renderWithProviders(<AuthShell>{p.el}</AuthShell>);
      expect(await screen.findAllByText(p.text)).not.toHaveLength(0);
      await expectNoA11yViolations(rendered.container);
      rendered.unmount();
    }
  });

  it('renders FastAPI PostgreSQL Help guide without legacy Mongo instructions and switches F6 titles to Tamil', async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(<AuthShell><Help /></AuthShell>);

    const heading = await screen.findByRole('heading', { name: /Help & acceptance tests/i });
    expect(heading).toBeInTheDocument();
    expect(screen.queryByText(/mongodump/i)).not.toBeInTheDocument();
    expect(screen.getByText(/PostgreSQL/i)).toBeInTheDocument();
    await expectNoA11yViolations(container);

    const taRender = renderWithProviders(<AuthShell><TamilHeadingsHarness /></AuthShell>);
    await user.click(await screen.findByRole('button', { name: 'Switch Tamil' }));
    expect(await screen.findByRole('heading', { name: 'முகப்பு பலகை' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'செயல்திறன் மேலாண்மை' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'ஒப்புதல்கள்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'உதவி & சோதனைகள்' })).toBeInTheDocument();
    taRender.unmount();
  });
});
