import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { PositionsPanel } from '../features/org/PositionsPanel';
import { RequisitionsPanel } from '../features/recruitment/RequisitionsPanel';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor, within } from './testUtils';

const C = '00000000-0000-0000-0000-000000000001';

const seat = (id: string, code: string, status: string, extra: object = {}) => ({
  position_id: id,
  company_id: C,
  position_code: code,
  designation_id: 'd1',
  branch_id: 'b1',
  department_id: 'dep1',
  team_id: null,
  grade_id: 'g1',
  reports_to_position_id: null,
  position_status: status,
  valid_from: '2026-01-01',
  valid_until: null,
  reserved: false,
  ...extra,
});

const seats = [
  seat('p1', 'POS-BOSS', 'FILLED'),
  seat('p2', 'POS-OPEN', 'VACANT', { reports_to_position_id: 'p1' }),
  seat('p3', 'POS-HELD', 'VACANT', { reserved: true }),
  seat('p4', 'POS-ICE', 'FROZEN'),
];

const list = (path: string, body: unknown) => http.get(`/api/v1${path}`, () => HttpResponse.json(body as object[]));

function mockOrg(sent: unknown[]) {
  server.use(
    list('/org/positions', seats),
    list('/org/branches', [{ branch_id: 'b1', company_id: C, branch_name: 'Salem' }]),
    list('/org/departments', [{ department_id: 'dep1', branch_id: 'b1', department_name: 'Accounts', valid_until: null }]),
    list('/org/teams', []),
    list('/org/grades', [{ grade_id: 'g1', company_id: C, grade_code: 'G4' }]),
    list('/org/designations', [{ designation_id: 'd1', title: 'Clerk', is_active: true }]),
    http.get('/api/v1/auth/csrf', () => HttpResponse.json({ csrf_token: 'test' })),
    http.post('/api/v1/org/positions', async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(seat('p9', 'POS-NEW', 'VACANT'), { status: 201 });
    }),
    http.post('/api/v1/org/positions/p2/freeze', () => {
      sent.push('froze');
      return HttpResponse.json(seat('p2', 'POS-OPEN', 'FROZEN'));
    }),
    http.post('/api/v1/org/positions/p4/unfreeze', () => {
      sent.push('unfroze');
      return HttpResponse.json(seat('p4', 'POS-ICE', 'VACANT'));
    }),
  );
}

const rowOf = async (code: string) => (await screen.findByRole('cell', { name: code })).closest('tr') as HTMLElement;

describe('HR-FR-004 — positions as budgeted seats', () => {
  it('shows each seat with its links and status', async () => {
    mockOrg([]);
    const { container } = renderWithProviders(<PositionsPanel companyId={C} />);
    const row = await rowOf('POS-OPEN');
    for (const text of ['Clerk', 'Salem / Accounts', 'G4', 'POS-BOSS', 'Vacant']) {
      expect(await within(row).findByText(text)).toBeInTheDocument();
    }
    expect(within(await rowOf('POS-HELD')).getByText('Reserved')).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('creates a seat with every listed link', async () => {
    const sent: unknown[] = [];
    mockOrg(sent);
    const user = userEvent.setup();
    renderWithProviders(<PositionsPanel companyId={C} />);
    await rowOf('POS-OPEN');
    await user.click(screen.getByRole('button', { name: 'Add position' }));
    await user.type(screen.getByLabelText('Position code'), 'POS-NEW');
    await screen.findByRole('option', { name: 'Accounts' });
    await user.selectOptions(screen.getByLabelText('Department'), 'dep1');
    await user.selectOptions(screen.getByLabelText('Grade'), 'g1');
    await user.selectOptions(screen.getByLabelText('Reports to'), 'p1');
    await user.click(screen.getByRole('button', { name: 'Create position' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      company_id: C,
      position_code: 'POS-NEW',
      designation_id: 'd1',
      branch_id: 'b1',
      department_id: 'dep1',
      grade_id: 'g1',
      reports_to_position_id: 'p1',
    });
  });

  it('offers freeze only for an open seat and unfreeze only for a frozen one', async () => {
    const sent: unknown[] = [];
    mockOrg(sent);
    const user = userEvent.setup();
    renderWithProviders(<PositionsPanel companyId={C} />);
    await rowOf('POS-OPEN');
    for (const code of ['POS-BOSS', 'POS-HELD', 'POS-ICE']) {
      expect(screen.queryByRole('button', { name: `Freeze position ${code}` })).not.toBeInTheDocument();
    }
    await user.click(screen.getByRole('button', { name: 'Freeze position POS-OPEN' }));
    await user.click(screen.getByRole('button', { name: 'Unfreeze position POS-ICE' }));
    await waitFor(() => expect(sent).toEqual(['froze', 'unfroze']));
  });

  it('offers only seats nobody holds or is promised to a hiring request', async () => {
    server.use(list('/talent/requisitions', []));
    const user = userEvent.setup();
    renderWithProviders(
      <RequisitionsPanel branches={[]} departments={[]} designations={[]} positions={seats} employees={[]} />,
    );
    await user.click(screen.getByRole('button', { name: 'New requisition' }));
    const options = within(screen.getByLabelText('Position')).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['None (proposed designation)', 'POS-OPEN']);
  });
});
