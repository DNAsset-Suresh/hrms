import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { Settings } from '../pages/Settings';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const COMPANY = '00000000-0000-0000-0000-000000000001';
const BRANCH = '00000000-0000-0000-0000-000000000002';

const department = (id: string, name: string, parent: string | null) => ({
  department_id: id,
  company_id: COMPANY,
  branch_id: BRANCH,
  parent_department_id: parent,
  department_code: name.toUpperCase(),
  department_name: name,
  head_position_id: null,
  valid_from: '2026-01-01',
  valid_until: null,
});

const departments = [
  department('ops', 'Operations', null),
  department('field', 'Field', 'ops'),
  department('fin', 'Finance', null),
];

function mockOrganisation(sent: unknown[]) {
  server.use(
    http.get('/api/v1/org/companies', () =>
      HttpResponse.json([
        {
          company_id: COMPANY,
          organisation_id: COMPANY,
          company_code: 'ONE',
          legal_name: 'One Pvt Ltd',
          payroll_currency: 'INR',
          company_status: 'ACTIVE',
        },
      ]),
    ),
    http.get('/api/v1/org/branches', () =>
      HttpResponse.json([
        {
          branch_id: BRANCH,
          company_id: COMPANY,
          office_id: BRANCH,
          branch_code: 'HO',
          branch_name: 'Head Office',
          is_head_office: true,
          reporting_pattern: 'HEAD_OFFICE',
          holiday_calendar_id: null,
          branch_manager_position_id: null,
          opened_on: null,
          closed_on: null,
          branch_status: 'ACTIVE',
        },
      ]),
    ),
    http.get('/api/v1/org/departments', () => HttpResponse.json(departments)),
    http.get('/api/v1/org/teams', () =>
      HttpResponse.json([
        { team_id: 't1', department_id: 'field', team_name: 'North Desk', lead_position_id: null, is_active: true },
      ]),
    ),
    http.post('/api/v1/org/departments', async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(department('new', 'Audit', 'ops'), { status: 201 });
    }),
    http.patch('/api/v1/org/departments/field', async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(department('field', 'Field', 'fin'));
    }),
    http.post('/api/v1/org/departments/ops/close', () =>
      HttpResponse.json(
        { error: { code: 'DEPARTMENT_HAS_ACTIVE_EMPLOYEES', message: 'Move the employees out first.' } },
        { status: 409 },
      ),
    ),
    http.get('/api/v1/auth/csrf', () => HttpResponse.json({ csrf_token: 'test' })),
  );
}

async function openDepartments(sent: unknown[]) {
  mockOrganisation(sent);
  const user = userEvent.setup();
  const view = renderWithProviders(<Settings />);
  await user.click(screen.getByRole('tab', { name: 'Departments & Teams' }));
  expect(await screen.findByText('North Desk')).toBeInTheDocument();
  return { user, ...view };
}

describe('HR-FR-002 — department tree on HR-SCR-01', () => {
  it('shows the tree with its teams and creates a sub-department', async () => {
    const sent: unknown[] = [];
    const { user, container } = await openDepartments(sent);
    expect(screen.getByText('Operations').closest('li')).toContainElement(screen.getByText('Field'));
    await expectNoA11yViolations(container);

    await user.click(screen.getByRole('button', { name: 'Add sub-department to Operations' }));
    expect(screen.getByLabelText('Parent department')).toHaveValue('ops');
    await user.type(screen.getByLabelText('Department code'), 'AUD');
    await user.type(screen.getByLabelText('Department name'), 'Audit');
    await user.click(screen.getByRole('button', { name: 'Create department' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ parent_department_id: 'ops', branch_id: BRANCH });
  });

  it('moves a department and never offers itself or its children as the parent', async () => {
    const sent: unknown[] = [];
    const { user } = await openDepartments(sent);
    await user.click(screen.getByRole('button', { name: 'Edit Operations' }));
    const options = () => Array.from(screen.getByLabelText<HTMLSelectElement>('Parent department').options, (o) => o.value);
    expect(options()).toEqual(['', 'fin']);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Edit Field' }));
    await user.selectOptions(screen.getByLabelText('Parent department'), 'fin');
    await user.click(screen.getByRole('button', { name: 'Save department' }));
    await waitFor(() => expect(sent).toEqual([{ department_name: 'Field', parent_department_id: 'fin' }]));
  });

  it('says why a department cannot be closed', async () => {
    const { user } = await openDepartments([]);
    await user.click(screen.getByRole('button', { name: 'Close Operations' }));
    await user.click(screen.getByRole('button', { name: 'Close department' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Move the employees out first.');
  });
});
