import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { canViewNav } from '../components/layout/navConfig';
import { useI18n } from '../hooks/i18n';
import { Audit } from '../pages/Audit';
import { Settings } from '../pages/Settings';
import { normalizeAuthMe } from '../services/authAdapter';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent } from './testUtils';

const BASE_ME: Omit<AuthMeOut, 'roles' | 'permissions'> = {
  user_id: '00000000-0000-0000-0000-000000000101',
  company_id: '00000000-0000-0000-0000-000000000001',
  employee_id: null,
  display_name: 'Test Role',
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL'],
  explicit_denies: [],
  assigned_branch_ids: [],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 0,
  csrf_token: 'csrf-role-matrix',
  employee: null,
};

function makeMe(role: string, permissions: readonly string[]) {
  return normalizeAuthMe({ ...BASE_ME, roles: [role], permissions: [...permissions] });
}

function I18nSwitchProbe({ children }: { readonly children: React.ReactNode }) {
  const { setLang } = useI18n();
  return (
    <>
      <button type="button" onClick={() => setLang('ta')}>
        Switch Tamil
      </button>
      {children}
    </>
  );
}

describe('F2 Phase 4 — 12-Role Boundary Matrix & Bilingual i18n (en/ta)', () => {
  it('enforces exact F2 route visibility across all 12 R1 roles based on backend permissions', () => {
    const matrix: readonly {
      readonly role: string;
      readonly permissions: readonly string[];
      readonly expected: {
        readonly orgChart: boolean;
        readonly settings: boolean;
        readonly governance: boolean;
        readonly crmsAccess: boolean;
        readonly audit: boolean;
      };
    }[] = [
      {
        role: 'OVERALL_ADMIN',
        permissions: ['org.configure', 'user.administer', 'role.mapping.manage', 'policy.test.run'],
        expected: { orgChart: true, settings: true, governance: true, crmsAccess: true, audit: true },
      },
      {
        role: 'HR_ADMIN',
        permissions: ['employee.view', 'leave.approve', 'policy.test.run'],
        expected: { orgChart: true, settings: true, governance: true, crmsAccess: true, audit: true },
      },
      {
        role: 'CTO',
        permissions: ['it.systems.manage', 'security.audit.view', 'employee.directory.view', 'policy.test.run'],
        expected: { orgChart: true, settings: false, governance: true, crmsAccess: false, audit: true },
      },
      {
        role: 'CFO',
        permissions: ['payroll.view', 'payroll.finalize', 'expense.approve.final'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
      {
        role: 'FINANCIAL_ADMIN',
        permissions: ['payroll.configure', 'payroll.view', 'expense.verify'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
      {
        role: 'LEGAL_ADMIN',
        permissions: ['legal.records.view', 'contract.manage'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
      {
        role: 'CEO',
        permissions: ['org.performance.view', 'branch.summary.view', 'hr.dashboard.view'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: true },
      },
      {
        role: 'BOARD_CHAIRPERSON',
        permissions: ['org.performance.view', 'board.documents.view'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: true },
      },
      {
        role: 'BRANCH_MANAGER',
        permissions: ['employee.view', 'attendance.view'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
      {
        role: 'DEPARTMENT_HEAD',
        permissions: ['employee.view', 'leave.recommend'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
      {
        role: 'TEAM_LEAD',
        permissions: ['team.view', 'attendance.view'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
      {
        role: 'EMPLOYEE',
        permissions: ['self.view', 'leave.self'],
        expected: { orgChart: true, settings: false, governance: false, crmsAccess: false, audit: false },
      },
    ];

    for (const row of matrix) {
      const me = makeMe(row.role, row.permissions);
      expect(canViewNav(me, '/org-chart'), `${row.role} org-chart`).toBe(row.expected.orgChart);
      expect(canViewNav(me, '/settings'), `${row.role} settings`).toBe(row.expected.settings);
      expect(canViewNav(me, '/governance'), `${row.role} governance`).toBe(row.expected.governance);
      expect(canViewNav(me, '/crms-access'), `${row.role} crms-access`).toBe(row.expected.crmsAccess);
      expect(canViewNav(me, '/audit'), `${row.role} audit`).toBe(row.expected.audit);
    }
  });

  it('switches Settings and Audit headings seamlessly between English and Tamil', async () => {
    server.use(
      http.get('/api/v1/org/companies', () => HttpResponse.json([])),
      http.get('/api/v1/org/branches', () => HttpResponse.json([])),
      http.get('/api/v1/governance/policy-decisions', () => HttpResponse.json([])),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(
      <main>
        <I18nSwitchProbe>
          <Settings />
          <Audit />
        </I18nSwitchProbe>
      </main>,
    );

    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Audit & Policy Decision Trail' })).toBeInTheDocument();
    await expectNoA11yViolations(container);

    await user.click(screen.getByRole('button', { name: 'Switch Tamil' }));

    expect(await screen.findByRole('heading', { name: 'அமைப்புகள்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'தணிக்கை & கொள்கை முடிவுப் பதிவு' })).toBeInTheDocument();
  });
});
