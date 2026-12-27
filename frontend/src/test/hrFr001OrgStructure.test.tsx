import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { Settings } from '../pages/Settings';
import { setCsrf } from '../services/api';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const ORG_ID = '00000000-0000-0000-0000-000000000091';
const COMPANY_ID = '00000000-0000-0000-0000-000000000001';
const HO_OFFICE_ID = '00000000-0000-0000-0000-000000000311';
const SHARED_OFFICE_ID = '00000000-0000-0000-0000-000000000312';
const HO_BRANCH_ID = '00000000-0000-0000-0000-000000000301';

describe('HR-FR-001 — Company, Head Office & Shared Office UI (HR-SCR-01)', () => {
  it('supports atomic Company + HO creation, shared-office browse, HO uniqueness guard, and 409 input retention', async () => {
    setCsrf('csrf-hr-fr-001');
    let createdCompanyPayload: unknown;
    let createBranchAttempts = 0;

    server.use(
      http.get('/api/v1/org/companies', () =>
        HttpResponse.json([
          {
            company_id: COMPANY_ID,
            organisation_id: ORG_ID,
            company_code: 'BTP',
            legal_name: 'BuyTrustedProperty Pvt Ltd',
            payroll_currency: 'INR',
            company_status: 'ACTIVE',
          },
        ]),
      ),
      http.get('/api/v1/org/branches', () =>
        HttpResponse.json([
          {
            branch_id: HO_BRANCH_ID,
            company_id: COMPANY_ID,
            office_id: HO_OFFICE_ID,
            branch_code: 'BTP-HO',
            branch_name: 'Chennai Head Office',
            is_head_office: true,
            reporting_pattern: 'HEAD_OFFICE',
            holiday_calendar_id: null,
            branch_manager_position_id: null,
            opened_on: '2026-01-01',
            closed_on: null,
            branch_status: 'ACTIVE',
          },
        ]),
      ),
      http.post('/api/v1/org/companies', async ({ request }) => {
        createdCompanyPayload = await request.json();
        return HttpResponse.json(
          {
            company_id: '00000000-0000-0000-0000-000000000002',
            organisation_id: ORG_ID,
            company_code: 'BTP2',
            legal_name: 'BTP Subsidiary Pvt Ltd',
            payroll_currency: 'INR',
            company_status: 'ACTIVE',
          },
          { status: 201 },
        );
      }),
      http.get('/api/v1/org/shared-offices', () =>
        HttpResponse.json([
          {
            office_id: HO_OFFICE_ID,
            organisation_id: ORG_ID,
            office_code: 'OFF-HO',
            office_name: 'Shared HO Office',
            office_status: 'ACTIVE',
            parent_office_id: null,
            is_mapped_in_hrms: true,
            mapped_branch_id: HO_BRANCH_ID,
          },
          {
            office_id: SHARED_OFFICE_ID,
            organisation_id: ORG_ID,
            office_code: 'OFF-MDU',
            office_name: 'Madurai Shared Office',
            office_status: 'ACTIVE',
            parent_office_id: HO_OFFICE_ID,
            is_mapped_in_hrms: false,
            mapped_branch_id: null,
          },
        ]),
      ),
      http.post('/api/v1/org/branches', () => {
        createBranchAttempts += 1;
        return HttpResponse.json(
          {
            error: {
              code: 'OFFICE_ALREADY_MAPPED',
              message: 'Shared office_id is already mapped to an HRMS branch.',
              correlation_id: 'corr-1',
            },
          },
          { status: 409 },
        );
      }),
    );

    const user = userEvent.setup();
    const { container } = renderWithProviders(<Settings />);

    expect(await screen.findByText('BuyTrustedProperty Pvt Ltd')).toBeInTheDocument();
    expect(screen.getByText('Chennai Head Office')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await expectNoA11yViolations(container);

    // 1) Atomic Company + Head Office modal creation
    await user.click(screen.getByRole('button', { name: 'Add company' }));
    await user.type(screen.getByLabelText('Organisation UUID'), ORG_ID);
    await user.type(screen.getByLabelText('Company code'), 'BTP2');
    await user.type(screen.getByLabelText('Legal name'), 'BTP Subsidiary Pvt Ltd');
    await user.click(screen.getByLabelText('Create Head Office atomically with company'));
    await user.type(screen.getByLabelText('Head Office Shared office UUID'), SHARED_OFFICE_ID);
    await user.type(screen.getByLabelText('Head Office code'), 'BTP2-HO');
    await user.type(screen.getByLabelText('Head Office name'), 'BTP2 Head Office');
    await user.click(screen.getByRole('button', { name: 'Create company' }));

    await waitFor(() =>
      expect(createdCompanyPayload).toMatchObject({
        organisation_id: ORG_ID,
        company_code: 'BTP2',
        head_office: {
          office_id: SHARED_OFFICE_ID,
          branch_code: 'BTP2-HO',
          branch_name: 'BTP2 Head Office',
        },
      }),
    );

    // 2) Open Branch modal: HO checkbox disabled cleanly when HO exists, browse shared offices, 409 retains input
    await user.click(screen.getByRole('button', { name: 'Open branch' }));
    const hoChk = screen.getByLabelText('Mark as Head Office');
    expect(hoChk).toBeDisabled();
    expect(screen.getByText(/Head Office already assigned/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Browse shared offices' }));
    const officeSelect = await screen.findByLabelText('Select authoritative shared office');
    await user.selectOptions(officeSelect, SHARED_OFFICE_ID);
    expect(screen.getByLabelText('Shared office UUID')).toHaveValue(SHARED_OFFICE_ID);

    await user.type(screen.getByLabelText('Branch code'), 'MDU-01');
    await user.type(screen.getByLabelText('Branch name'), 'Madurai Branch');
    await user.click(screen.getByRole('button', { name: 'Create branch' }));

    await waitFor(() => expect(createBranchAttempts).toBe(1));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Shared office_id is already mapped');
    expect(screen.getByLabelText('Branch code')).toHaveValue('MDU-01');
  });
});
