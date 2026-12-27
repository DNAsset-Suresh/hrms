import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AccountManagement } from '../features/accounts/AccountManagement';
import { AuthProvider, useAuth } from '../hooks/auth';
import { useI18n } from '../hooks/i18n';
import { EmployeeProfiles } from '../pages/EmployeeProfiles';
import { Employees } from '../pages/Employees';
import { WorkLocations } from '../pages/WorkLocations';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const BRANCH_ID_2 = '00000000-0000-0000-0000-000000000012';
const OFFICE_ID = '00000000-0000-0000-0000-000000000021';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const FRANCHISE_ID = '00000000-0000-0000-0000-000000000301';
const PERSONA_ID = '00000000-0000-0000-0000-000000000401';
const GRANT_ID = '00000000-0000-0000-0000-000000000501';

const HR_ME: AuthMeOut = {
  user_id: '00000000-0000-0000-0000-000000000099',
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['employee.view', 'employee.lifecycle.manage', 'org.configure', 'user.administer'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f3-p4',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Human Resources',
    designation_title: 'HR Lead',
    employee_status: 'ACTIVE',
    branch_id: BRANCH_ID,
  },
};

function AuthAndI18nHarness({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <AuthReady>{children}</AuthReady>
    </AuthProvider>
  );
}

function AuthReady({ children }: { readonly children: React.ReactNode }) {
  const { me, loading } = useAuth();
  const { setLang } = useI18n();
  if (loading || !me) return <div>Loading session…</div>;
  return (
    <>
      <button type="button" onClick={() => setLang('ta')}>
        Switch Tamil
      </button>
      {children}
    </>
  );
}

describe('F3 Phase 4 — WorkLocations (Field Force), AccountManagement & Bilingual i18n', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('loads FastAPI district offices, maps branch district, updates field officer base coordinates, and views franchise staff', async () => {
    const user = userEvent.setup();
    let mappings: Array<{
      district_code: string;
      branch_id: string;
      office_id: string;
      branch_code: string;
      branch_name: string;
      branch_manager_position_id: string | null;
    }> = [
      {
        district_code: 'CHN',
        branch_id: BRANCH_ID,
        office_id: OFFICE_ID,
        branch_code: 'BR-CHN',
        branch_name: 'Chennai HQ',
        branch_manager_position_id: null,
      },
    ];
    let locationCalls = 0;

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/districts/offices', () => HttpResponse.json(mappings)),
      http.get('/api/v1/org/branches', () =>
        HttpResponse.json([
          {
            branch_id: BRANCH_ID,
            company_id: COMP_ID,
            office_id: OFFICE_ID,
            branch_code: 'BR-CHN',
            branch_name: 'Chennai HQ',
            is_head_office: true,
            reporting_pattern: 'HEAD_OFFICE',
            branch_manager_position_id: null,
            opened_on: '2024-01-01',
            closed_on: null,
            branch_status: 'ACTIVE',
          },
          {
            branch_id: BRANCH_ID_2,
            company_id: COMP_ID,
            office_id: OFFICE_ID,
            branch_code: 'BR-MDU',
            branch_name: 'Madurai South',
            is_head_office: false,
            reporting_pattern: 'SMALL_BRANCH',
            branch_manager_position_id: null,
            opened_on: '2024-06-01',
            closed_on: null,
            branch_status: 'ACTIVE',
          },
        ]),
      ),
      http.get('/api/v1/districts/field-officers', () =>
        HttpResponse.json([
          {
            employee_id: EMP_ID,
            employee_number: 'EMP-205',
            display_name: 'Karthik Subramanian',
            employment_type: 'PERMANENT',
            branch_id: BRANCH_ID,
            available_today: true,
          },
        ]),
      ),
      http.get('/api/v1/franchises', () =>
        HttpResponse.json([
          {
            franchise_id: FRANCHISE_ID,
            organisation_id: COMP_ID,
            franchise_name: 'Kaveri Mobility Partner',
            status: 'ACTIVE',
            agreements: [],
            territories: [
              {
                franchise_territory_id: '00000000-0000-0000-0000-000000000601',
                franchise_agreement_id: '00000000-0000-0000-0000-000000000602',
                district_code: 'MDU',
                is_exclusive: true,
              },
            ],
          },
        ]),
      ),
      http.get(`/api/v1/franchises/${FRANCHISE_ID}/staff`, () =>
        HttpResponse.json([
          {
            employee_id: '00000000-0000-0000-0000-000000000199',
            employee_number: 'FRN-019',
            display_name: 'Divya Rajan',
            employment_type: 'FRANCHISE_STAFF',
            branch_id: BRANCH_ID_2,
            available_today: true,
          },
        ]),
      ),
      http.post('/api/v1/districts/mappings', async ({ request }) => {
        const body = (await request.json()) as { branch_id: string; district_code: string; is_active?: boolean };
        mappings = [
          ...mappings,
          {
            district_code: body.district_code,
            branch_id: body.branch_id,
            office_id: OFFICE_ID,
            branch_code: 'BR-MDU',
            branch_name: 'Madurai South',
            branch_manager_position_id: null,
          },
        ];
        return HttpResponse.json(
          {
            branch_district_id: '00000000-0000-0000-0000-000000000701',
            branch_id: body.branch_id,
            district_code: body.district_code,
            is_active: body.is_active ?? true,
          },
          { status: 201 },
        );
      }),
      http.put(`/api/v1/districts/field-officers/${EMP_ID}/base-location`, async ({ request }) => {
        locationCalls += 1;
        const body = (await request.json()) as { latitude: number; longitude: number };
        expect(body.latitude).toBeCloseTo(13.0827, 4);
        expect(body.longitude).toBeCloseTo(80.2707, 4);
        return HttpResponse.json({
          worker_location_id: '00000000-0000-0000-0000-000000000801',
          employee_id: EMP_ID,
          updated_by_user_id: HR_ME.user_id,
        });
      }),
    );

    const { container } = renderWithProviders(
      <AuthAndI18nHarness>
        <WorkLocations />
      </AuthAndI18nHarness>,
    );

    expect(await screen.findByText('Chennai HQ')).toBeInTheDocument();
    expect(screen.getByText('Karthik Subramanian')).toBeInTheDocument();
    expect(screen.getByText('EMP-205')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Map branch district' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/Branch/i), BRANCH_ID_2);
    await user.type(within(dialog).getByLabelText(/District code/i), 'mdu');
    await user.click(within(dialog).getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByText('Madurai South')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Set base location' }));
    const locDialog = await screen.findByRole('dialog');
    const latInput = within(locDialog).getByLabelText(/Latitude/i);
    const lngInput = within(locDialog).getByLabelText(/Longitude/i);
    await user.clear(latInput);
    await user.type(latInput, '13.0827');
    await user.clear(lngInput);
    await user.type(lngInput, '80.2707');
    await user.click(within(locDialog).getByRole('button', { name: 'Save base location' }));
    await waitFor(() => expect(locationCalls).toBe(1));

    await user.selectOptions(screen.getByLabelText(/Inspect franchise staff/i), FRANCHISE_ID);
    expect(await screen.findByText('Divya Rajan')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch Tamil' }));
    expect(await screen.findByRole('heading', { name: 'பணி இடங்கள் & களப் பணியாளர்கள்' })).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('renders read-only Shared Core provisioning notice and CRMS summary in AccountManagement with zero legacy calls', async () => {
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/crms-access/personas', () =>
        HttpResponse.json([
          {
            persona_id: PERSONA_ID,
            system_code: 'CRMS',
            persona_code: 'FIELD_VERIFIER',
            role_ids: [],
            grantable_by: ['HR_ADMIN'],
            scope_type: 'DISTRICT',
          },
        ]),
      ),
      http.get('/api/v1/crms-access/grants', () =>
        HttpResponse.json([
          {
            grant_id: GRANT_ID,
            employee_id: EMP_ID,
            board_member_id: null,
            persona_id: PERSONA_ID,
            scope_office_id: null,
            granted_by_user_id: HR_ME.user_id,
            reason: 'Field assignment verification',
            valid_from: '2026-12-01T00:00:00Z',
            revoked_at: null,
          },
        ]),
      ),
    );

    const { container } = renderWithProviders(
      <AuthAndI18nHarness>
        <AccountManagement />
      </AuthAndI18nHarness>,
    );
    expect(await screen.findByText('Owned by BTP Shared Core')).toBeInTheDocument();
    expect(await screen.findByText('FIELD_VERIFIER')).toBeInTheDocument();
    expect(screen.getByText('Field assignment verification')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Manage CRMS Personas/i })).toHaveAttribute('href', '/crms-access');
    await expectNoA11yViolations(container);
  });

  it('switches Employees and EmployeeProfiles headings to Tamil cleanly', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/org/companies', () => HttpResponse.json([])),
      http.get('/api/v1/org/branches', () => HttpResponse.json([])),
      http.get('/api/v1/org/departments', () => HttpResponse.json([])),
      http.get('/api/v1/org/designations', () => HttpResponse.json([])),
      http.get('/api/v1/employees', () => HttpResponse.json([])),
    );

    renderWithProviders(
      <AuthAndI18nHarness>
        <Employees />
        <EmployeeProfiles />
      </AuthAndI18nHarness>,
    );

    expect(await screen.findByRole('heading', { name: 'Employees' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Employee Profiles' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch Tamil' }));
    expect(await screen.findByRole('heading', { name: 'பணியாளர்கள்' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'பணியாளர் சுயவிவரங்கள்' })).toBeInTheDocument();
  });
});
