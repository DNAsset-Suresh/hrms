import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { Settings } from '../pages/Settings';
import { server } from './setup';
import { renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const OWN = '00000000-0000-0000-0000-000000000001';
const OTHER = '00000000-0000-0000-0000-000000000002';

const company = (id: string, code: string) => ({
  company_id: id,
  organisation_id: id,
  company_code: code,
  legal_name: `${code} Pvt Ltd`,
  payroll_currency: 'INR',
  company_status: 'ACTIVE',
});

const headOffice = (companyId: string, name: string) => ({
  branch_id: companyId,
  company_id: companyId,
  office_id: companyId,
  branch_code: `${name}-HO`,
  branch_name: name,
  is_head_office: true,
  reporting_pattern: 'HEAD_OFFICE',
  holiday_calendar_id: null,
  branch_manager_position_id: null,
  opened_on: null,
  closed_on: null,
  branch_status: 'ACTIVE',
});

describe('HR-FR-001 — Overall Admin switches company on HR-SCR-01', () => {
  it('lists every permitted company and loads the branches of the chosen one', async () => {
    let companiesQuery = '';
    server.use(
      http.get('/api/v1/org/companies', ({ request }) => {
        const all = new URL(request.url).searchParams.get('all_companies') === 'true';
        if (all) companiesQuery = 'all';
        return HttpResponse.json(all ? [company(OWN, 'ONE'), company(OTHER, 'TWO')] : [company(OWN, 'ONE')]);
      }),
      http.get('/api/v1/org/branches', ({ request }) => {
        const chosen = new URL(request.url).searchParams.get('company_id');
        return HttpResponse.json(
          chosen === OTHER ? [headOffice(OTHER, 'Second Office')] : [headOffice(OWN, 'First Office')],
        );
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<Settings />);

    expect(await screen.findByText('First Office')).toBeInTheDocument();
    expect(companiesQuery).toBe('all');
    await user.selectOptions(screen.getByLabelText('Show branches of'), OTHER);
    expect(await screen.findByText('Second Office')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('First Office')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Open branch' }));
    expect(screen.getByLabelText('Company')).toHaveValue(OTHER);
  });
});
