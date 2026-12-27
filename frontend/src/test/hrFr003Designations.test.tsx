import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { DesignationPositionPanel } from '../features/org/DesignationPositionPanel';
import { RoleMappingsAndRecertPanel } from '../features/governance/RoleMappingsAndRecertPanel';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const COMPANY = '00000000-0000-0000-0000-000000000001';

const title = (id: string, name: string, active = true) => ({
  designation_id: id,
  company_id: COMPANY,
  designation_code: id.toUpperCase(),
  title: name,
  title_ta: null,
  role_category: 'BRANCH_WORKFORCE',
  default_grade_id: null,
  is_active: active,
});

const empty = (path: string) => http.get(`/api/v1${path}`, () => HttpResponse.json([]));

function mockTitles(sent: unknown[]) {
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
    empty('/org/branches'),
    empty('/org/grades'),
    empty('/org/positions'),
    http.get('/api/v1/org/designations', () =>
      HttpResponse.json([title('clerk', 'Clerk'), title('old', 'Old Title', false)]),
    ),
    http.patch('/api/v1/org/designations/clerk', async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(title('clerk', 'Senior Clerk'));
    }),
    http.post('/api/v1/org/designations/clerk/close', () => {
      sent.push('closed');
      return HttpResponse.json(title('clerk', 'Clerk', false));
    }),
    http.get('/api/v1/auth/csrf', () => HttpResponse.json({ csrf_token: 'test' })),
  );
}

const mapping = {
  role_mapping_id: 'm1',
  designation_id: 'clerk',
  designation_code: 'CLERK',
  unit_type: 'ANY',
  shared_role_id: 'r1',
  role_code: 'BRANCH_MANAGER',
  scope_code: 'BRANCH',
  allowed_classes: ['INTERNAL'],
  denied_classes: [],
  version_no: 1,
  mapping_status: 'PENDING',
  proposed_by_user_id: 'u1',
  approved_by_user_id: null,
  is_approved: false,
  created_by_user_id: 'u1',
  valid_from: null,
  valid_until: null,
};

function mockMappings(sent: unknown[]) {
  server.use(
    http.get('/api/v1/governance/role-mappings', () => HttpResponse.json([mapping])),
    empty('/governance/recertifications'),
    http.get('/api/v1/governance/access-roles', () =>
      HttpResponse.json([
        { shared_role_id: 'r1', role_code: 'BRANCH_MANAGER' },
        { shared_role_id: 'r2', role_code: 'HR_ADMIN' },
      ]),
    ),
    http.get('/api/v1/org/designations', () => HttpResponse.json([title('clerk', 'Clerk')])),
    http.post('/api/v1/governance/role-mappings', async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(mapping, { status: 201 });
    }),
    http.post('/api/v1/governance/role-mappings/m1/reject', () => {
      sent.push('rejected');
      return HttpResponse.json({ ...mapping, mapping_status: 'REJECTED' });
    }),
    http.get('/api/v1/auth/csrf', () => HttpResponse.json({ csrf_token: 'test' })),
  );
}

describe('HR-FR-003 — job titles kept apart from access roles', () => {
  it('says a title gives no access and renames one without touching its code', async () => {
    const sent: unknown[] = [];
    mockTitles(sent);
    const user = userEvent.setup();
    const { container } = renderWithProviders(<DesignationPositionPanel />);
    expect(screen.getByText(/A job title gives no access/)).toBeInTheDocument();
    expect(await screen.findByText('Retired')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retire Old Title' })).not.toBeInTheDocument();
    await expectNoA11yViolations(container);

    await user.click(screen.getByRole('button', { name: 'Rename Clerk' }));
    await user.clear(screen.getByLabelText('Title'));
    await user.type(screen.getByLabelText('Title'), 'Senior Clerk');
    await user.click(screen.getByRole('button', { name: 'Save title' }));
    await waitFor(() =>
      expect(sent).toEqual([{ title: 'Senior Clerk', title_ta: null, role_category: 'BRANCH_WORKFORCE' }]),
    );
  });

  it('retires a title after confirmation', async () => {
    const sent: unknown[] = [];
    mockTitles(sent);
    const user = userEvent.setup();
    renderWithProviders(<DesignationPositionPanel />);
    await user.click(await screen.findByRole('button', { name: 'Retire Clerk' }));
    await user.click(screen.getByRole('button', { name: 'Retire title' }));
    await waitFor(() => expect(sent).toEqual(['closed']));
  });

  it('proposes a mapping by choosing the title and access role from lists', async () => {
    const sent: unknown[] = [];
    mockMappings(sent);
    const user = userEvent.setup();
    renderWithProviders(<RoleMappingsAndRecertPanel />);
    expect(await screen.findByText('Pending')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Propose mapping' }));
    await screen.findByRole('option', { name: 'HR_ADMIN' });
    await user.selectOptions(screen.getByLabelText('Job title'), 'clerk');
    await user.selectOptions(screen.getByLabelText('Access role'), 'r2');
    await user.click(screen.getByRole('button', { name: 'Submit proposal' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ designation_id: 'clerk', shared_role_id: 'r2' });
  });

  it('rejects a pending mapping', async () => {
    const sent: unknown[] = [];
    mockMappings(sent);
    const user = userEvent.setup();
    renderWithProviders(<RoleMappingsAndRecertPanel />);
    await user.click(await screen.findByRole('button', { name: 'Reject mapping for CLERK' }));
    await waitFor(() => expect(sent).toEqual(['rejected']));
  });
});
