import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { OrgChart } from '../pages/OrgChart';
import { Settings } from '../pages/Settings';
import { setCsrf } from '../services/api';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const ORG_ID = '00000000-0000-0000-0000-000000000090';
const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const OFFICE_ID = '00000000-0000-0000-0000-000000000310';
const BRANCH_ID = '00000000-0000-0000-0000-000000000301';
const DEPT_ID = '00000000-0000-0000-0000-000000000401';
const DESIG_ID = '00000000-0000-0000-0000-000000000501';

function installOrgSettingsHandlers(captures: {
  createdBranch?: unknown;
  publishedDoc?: unknown;
  createdReportingLine?: unknown;
  exportedFormat?: string;
}) {
  server.use(
    http.get('/api/v1/org/companies', () =>
      HttpResponse.json([
        {
          company_id: COMPANY_ID,
          organisation_id: ORG_ID,
          company_code: 'DNA',
          legal_name: 'DNAsset India Pvt Ltd',
          payroll_currency: 'INR',
          company_status: 'ACTIVE',
        },
      ]),
    ),
    http.get('/api/v1/org/branches', () =>
      HttpResponse.json([
        {
          branch_id: BRANCH_ID,
          company_id: COMPANY_ID,
          office_id: OFFICE_ID,
          branch_code: 'CHN-01',
          branch_name: 'Chennai HQ',
          is_head_office: true,
          reporting_pattern: 'HEAD_OFFICE',
          branch_manager_position_id: null,
          opened_on: '2024-01-01',
          closed_on: null,
          branch_status: 'ACTIVE',
        },
      ]),
    ),
    http.post('/api/v1/org/branches', async ({ request }) => {
      captures.createdBranch = await request.json();
      return HttpResponse.json(
        {
          branch_id: '00000000-0000-0000-0000-000000000302',
          company_id: COMPANY_ID,
          office_id: OFFICE_ID,
          branch_code: 'CBE-02',
          branch_name: 'Coimbatore Branch',
          is_head_office: false,
          reporting_pattern: 'SMALL_BRANCH',
          branch_manager_position_id: null,
          opened_on: null,
          closed_on: null,
          branch_status: 'ACTIVE',
        },
        { status: 201 },
      );
    }),
    http.get('/api/v1/org/departments', () =>
      HttpResponse.json([
        {
          department_id: DEPT_ID,
          company_id: COMPANY_ID,
          branch_id: BRANCH_ID,
          parent_department_id: null,
          department_code: 'OPS',
          department_name: 'Operations',
          head_position_id: null,
          valid_from: '2024-01-01',
          valid_until: null,
        },
      ]),
    ),
    http.get('/api/v1/org/teams', () =>
      HttpResponse.json([
        {
          team_id: '00000000-0000-0000-0000-000000000450',
          department_id: DEPT_ID,
          team_name: 'Field Desk',
          lead_position_id: null,
          is_active: true,
        },
      ]),
    ),
    http.get('/api/v1/org/designations', () =>
      HttpResponse.json([
        {
          designation_id: DESIG_ID,
          company_id: COMPANY_ID,
          designation_code: 'HR_LEAD',
          title: 'HR Lead',
          title_ta: null,
          role_category: 'CORPORATE_ADMIN',
          default_grade_id: null,
          is_active: true,
        },
      ]),
    ),
    http.get('/api/v1/org/grades', () =>
      HttpResponse.json([
        {
          grade_id: '00000000-0000-0000-0000-000000000510',
          company_id: COMPANY_ID,
          grade_code: 'G3',
          band_min: '40000',
          band_max: '75000',
          currency_code: 'INR',
        },
      ]),
    ),
    http.get('/api/v1/org/positions', () => HttpResponse.json([])),
    http.get('/api/v1/board/members', () =>
      HttpResponse.json([
        {
          board_member_id: '00000000-0000-0000-0000-000000000601',
          company_id: COMPANY_ID,
          user_id: '00000000-0000-0000-0000-000000000101',
          employee_id: null,
          board_role: 'CHAIRPERSON',
          committees: ['Audit'],
          term_start: '2024-04-01',
          term_end: null,
        },
      ]),
    ),
    http.get('/api/v1/board/meetings', () => HttpResponse.json([])),
    http.get('/api/v1/board/documents', () => HttpResponse.json([])),
    http.post('/api/v1/board/documents', async ({ request }) => {
      captures.publishedDoc = await request.json();
      return HttpResponse.json(
        {
          board_document_id: '00000000-0000-0000-0000-000000000620',
          board_meeting_id: null,
          document_id: '00000000-0000-0000-0000-000000000699',
          title: 'Q4 Resolution',
          sensitivity_class: 'BOARD',
          published_at: '2026-12-20T00:00:00Z',
        },
        { status: 201 },
      );
    }),
    http.get('/api/v1/org/chart', () =>
      HttpResponse.json({
        nodes: [
          {
            employee_id: '00000000-0000-0000-0000-000000000201',
            employee_number: 'EMP-101',
            display_name: 'Meera Iyer',
            designation_title: 'HR Lead',
            branch_id: BRANCH_ID,
            branch_name: 'Chennai HQ',
            department_name: 'Operations',
          },
        ],
        edges: [
          {
            employee_id: '00000000-0000-0000-0000-000000000201',
            manager_employee_id: '00000000-0000-0000-0000-000000000202',
            line_type: 'SOLID',
            purpose_code: null,
          },
          {
            employee_id: '00000000-0000-0000-0000-000000000201',
            manager_employee_id: '00000000-0000-0000-0000-000000000203',
            line_type: 'DOTTED',
            purpose_code: 'FINANCE_POLICY',
          },
        ],
      }),
    ),
    http.get('/api/v1/districts/offices', () =>
      HttpResponse.json([
        {
          district_code: 'TN-CHN',
          branch_id: BRANCH_ID,
          office_id: OFFICE_ID,
          branch_code: 'CHN-01',
          branch_name: 'Chennai HQ',
          branch_manager_position_id: null,
        },
      ]),
    ),
    http.get('/api/v1/org/chart/export', ({ request }) => {
      captures.exportedFormat = new URL(request.url).searchParams.get('format') ?? '';
      return new HttpResponse('employee_number,display_name\nEMP-101,Meera Iyer\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv' },
      });
    }),
    http.post('/api/v1/org/reporting-lines', async ({ request }) => {
      captures.createdReportingLine = await request.json();
      return HttpResponse.json(
        {
          reporting_line_id: '00000000-0000-0000-0000-000000000499',
          employee_id: '00000000-0000-0000-0000-000000000201',
          manager_employee_id: '00000000-0000-0000-0000-000000000204',
          line_type: 'DOTTED',
          purpose_code: 'LEGAL_POLICY',
          valid_from: '2026-12-27',
          valid_until: null,
        },
        { status: 201 },
      );
    }),
  );
}

describe('F2 Phase 2 — Settings org panels & OrgChart (HR-SCR-01..03)', () => {
  it('renders FastAPI Settings tabs cleanly, opens a branch, and switches through Board governance', async () => {
    setCsrf('csrf-f2-p2-1');
    const captures: { createdBranch?: unknown; publishedDoc?: unknown } = {};
    installOrgSettingsHandlers(captures);

    const user = userEvent.setup();
    const { container } = renderWithProviders(<Settings />);

    // Assert Companies & Branches render without legacy /admin/* endpoints
    expect(await screen.findByText('DNAsset India Pvt Ltd')).toBeInTheDocument();
    expect(screen.getByText('Chennai HQ')).toBeInTheDocument();
    await expectNoA11yViolations(container);

    // Act — create a branch
    await user.click(screen.getByRole('button', { name: 'Open branch' }));
    await user.type(screen.getByLabelText('Shared office UUID'), OFFICE_ID);
    await user.type(screen.getByLabelText('Branch code'), 'CBE-02');
    await user.type(screen.getByLabelText('Branch name'), 'Coimbatore Branch');
    await user.click(screen.getByRole('button', { name: 'Create branch' }));

    await waitFor(() =>
      expect(captures.createdBranch).toMatchObject({
        company_id: COMPANY_ID,
        office_id: OFFICE_ID,
        branch_code: 'CBE-02',
        branch_name: 'Coimbatore Branch',
      }),
    );

    // Act — switch tabs and verify data loads
    await user.click(screen.getByRole('tab', { name: 'Departments & Teams' }));
    expect(await screen.findByText('Operations')).toBeInTheDocument();
    expect(screen.getByText('Field Desk')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Designations & Positions' }));
    expect(await screen.findByText('HR Lead')).toBeInTheDocument();
    expect(screen.getByText('G3')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Board Governance' }));
    expect(await screen.findByText('CHAIRPERSON')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Publish board document' }));
    await user.type(screen.getByLabelText('Document UUID'), '00000000-0000-0000-0000-000000000699');
    await user.type(screen.getByLabelText('Document title'), 'Q4 Resolution');
    await user.click(screen.getByRole('button', { name: 'Publish document' }));

    await waitFor(() =>
      expect(captures.publishedDoc).toMatchObject({
        document_id: '00000000-0000-0000-0000-000000000699',
        title: 'Q4 Resolution',
      }),
    );
  });

  it('renders OrgChart designation_title, filters solid vs dotted edges, exports CSV, and validates reporting line rules', async () => {
    setCsrf('csrf-f2-p2-2');
    const captures: { exportedFormat?: string; createdReportingLine?: unknown } = {};
    installOrgSettingsHandlers(captures);

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-chart');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      const user = userEvent.setup();
      const { container } = renderWithProviders(<OrgChart />);

      expect(await screen.findByText('Meera Iyer')).toBeInTheDocument();
      expect(screen.getByText('HR Lead')).toBeInTheDocument();
      expect(screen.getByText('FINANCE_POLICY')).toBeInTheDocument();
      expect(screen.getByText('SOLID')).toBeInTheDocument();
      await expectNoA11yViolations(container);

      // Act — filter to DOTTED only
      await user.selectOptions(screen.getByLabelText('Filter reporting line type'), 'DOTTED');
      expect(screen.queryByText('Operational (Solid)')).not.toBeInTheDocument();
      expect(screen.getByText('FINANCE_POLICY')).toBeInTheDocument();

      // Act — export CSV
      await user.click(screen.getByRole('button', { name: 'Export CSV' }));
      await waitFor(() => expect(captures.exportedFormat).toBe('csv'));

      // Act — add DOTTED reporting line (requires purpose_code)
      await user.click(screen.getByRole('button', { name: 'Add reporting line' }));
      await user.type(screen.getByLabelText('Employee UUID'), '00000000-0000-0000-0000-000000000201');
      await user.type(screen.getByLabelText('Manager employee UUID'), '00000000-0000-0000-0000-000000000204');
      await user.selectOptions(screen.getByLabelText('Line type'), 'DOTTED');
      await user.selectOptions(screen.getByLabelText('Dotted purpose'), 'LEGAL_POLICY');
      const dateInput = screen.getByLabelText('Effective from');
      await user.clear(dateInput);
      await user.type(dateInput, '2026-12-27');
      await user.click(screen.getByRole('button', { name: 'Save reporting line' }));

      await waitFor(() =>
        expect(captures.createdReportingLine).toMatchObject({
          line_type: 'DOTTED',
          purpose_code: 'LEGAL_POLICY',
          valid_from: '2026-12-27',
        }),
      );
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
    }
  });
});
