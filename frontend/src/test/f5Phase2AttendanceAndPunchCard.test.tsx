import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../hooks/auth';
import { Attendance } from '../pages/Attendance';
import { todayIST } from '../services/format';
import type { AuthMeOut } from '../types/auth';
import { server } from './setup';
import { expectNoA11yViolations, renderWithProviders, screen, userEvent, within } from './testUtils';

const COMP_ID = '00000000-0000-0000-0000-000000000001';
const BRANCH_ID = '00000000-0000-0000-0000-000000000011';
const EMP_ID = '00000000-0000-0000-0000-000000000101';
const USER_ID = '00000000-0000-0000-0000-000000000099';
const PERIOD_ID = '00000000-0000-0000-0000-000000000401';
const REC_ID = '00000000-0000-0000-0000-000000000501';
const EXC_ID = '00000000-0000-0000-0000-000000000601';
const REG_ID = '00000000-0000-0000-0000-000000000701';
const SHIFT_ID = '00000000-0000-0000-0000-000000000801';

const HR_ME: AuthMeOut = {
  user_id: USER_ID,
  company_id: COMP_ID,
  employee_id: EMP_ID,
  display_name: 'Meera Iyer',
  roles: ['HR_ADMIN'],
  permissions: ['attendance.manage', 'attendance.exception.review', 'attendance.view', 'attendance.self', 'employee.view'],
  allowed_classes: ['PUBLIC_DIRECTORY', 'INTERNAL', 'CONFIDENTIAL'],
  explicit_denies: [],
  assigned_branch_ids: [BRANCH_ID],
  department_subtree_ids: [],
  team_ids: [],
  is_active: true,
  mfa_verified: true,
  direct_reports: 2,
  csrf_token: 'csrf-f5-p2',
  employee: {
    employee_id: EMP_ID,
    employee_number: 'EMP-101',
    full_name: 'Meera Iyer',
    department_name: 'Engineering',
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

describe('F5 Phase 2 — Attendance Decomposition, PunchCard, Exceptions & Periods', () => {
  beforeEach(() => {
    localStorage.removeItem('hrms-lang');
  });

  it('punches IN via FastAPI, reviews exception, approves regularisation, and locks attendance period', async () => {
    const user = userEvent.setup();
    const today = todayIST();
    let records: Record<string, unknown>[] = [];
    let exceptions: {
      exception_id: string;
      attendance_record_id: string;
      exception_type: string;
      branch_id: string;
      department_id: string | null;
      review_status: string;
      reviewed_by_user_id: string | null;
      review_note: string | null;
    }[] = [
      {
        exception_id: EXC_ID,
        attendance_record_id: REC_ID,
        exception_type: 'LATE',
        branch_id: BRANCH_ID,
        department_id: null,
        review_status: 'OPEN',
        reviewed_by_user_id: null,
        review_note: null,
      },
    ];
    let regs: {
      regularisation_id: string;
      attendance_record_id: string;
      requested_in_at: string | null;
      requested_out_at: string | null;
      reason: string;
      request_status: string;
      decided_by_user_id: string | null;
    }[] = [
      {
        regularisation_id: REG_ID,
        attendance_record_id: REC_ID,
        requested_in_at: `${today}T04:00:00Z`,
        requested_out_at: `${today}T13:00:00Z`,
        reason: 'Client branch inspection',
        request_status: 'PENDING',
        decided_by_user_id: null,
      },
    ];
    let periods = [
      {
        attendance_period_id: PERIOD_ID,
        company_id: COMP_ID,
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        locked_at: null as string | null,
        locked_by_user_id: null as string | null,
      },
    ];
    let shifts: Record<string, unknown>[] = [];

    server.use(
      http.get('/api/v1/auth/me', () => HttpResponse.json(HR_ME)),
      http.get('/api/v1/employees', () =>
        HttpResponse.json([{ employee_id: EMP_ID, employee_number: 'EMP-101', display_name: 'Meera Iyer' }]),
      ),
      http.get('/api/v1/attendance/records', () => HttpResponse.json(records)),
      http.post('/api/v1/attendance/punch', async ({ request }) => {
        const body = (await request.json()) as { punch_kind: string; work_date: string; geo_consent_enabled: boolean };
        expect(body.punch_kind).toBe('IN');
        expect(body.geo_consent_enabled).toBe(false);
        const rec = {
          attendance_record_id: REC_ID,
          employee_id: EMP_ID,
          work_date: body.work_date,
          check_in_at: `${body.work_date}T04:05:00Z`,
          check_out_at: null,
          source: 'WEB',
          check_in_lat: null,
          check_in_lng: null,
          day_status: 'PRESENT',
          attendance_period_id: PERIOD_ID,
        };
        records = [rec];
        return HttpResponse.json(rec);
      }),
      http.get('/api/v1/attendance/exceptions', () => HttpResponse.json(exceptions)),
      http.post(`/api/v1/attendance/exceptions/${EXC_ID}/review`, () => {
        exceptions = [{ ...exceptions[0]!, review_status: 'ACCEPTED', review_note: 'Verified' }];
        return HttpResponse.json(exceptions[0]);
      }),
      http.get('/api/v1/attendance/regularisations', () => HttpResponse.json(regs)),
      http.post(`/api/v1/attendance/regularisations/${REG_ID}/decide`, () => {
        regs = [{ ...regs[0]!, request_status: 'APPROVED', decided_by_user_id: USER_ID }];
        return HttpResponse.json(regs[0]);
      }),
      http.get('/api/v1/attendance/shifts', () => HttpResponse.json(shifts)),
      http.post('/api/v1/attendance/shifts', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        shifts = [{ shift_id: SHIFT_ID, ...body, grace_minutes: 10, break_minutes: 60, week_offs: ['SUN'] }];
        return HttpResponse.json(shifts[0], { status: 201 });
      }),
      http.get('/api/v1/attendance/holiday-calendars', () => HttpResponse.json([])),
      http.get('/api/v1/attendance/periods', () => HttpResponse.json(periods)),
      http.post(`/api/v1/attendance/periods/${PERIOD_ID}/lock`, () => {
        periods = [{ ...periods[0]!, locked_at: '2026-12-31T23:59:00Z', locked_by_user_id: USER_ID }];
        return HttpResponse.json(periods[0]);
      }),
    );

    const { container } = renderWithProviders(
      <AuthShell>
        <Attendance />
      </AuthShell>,
    );

    // 1. Punch In
    await user.click(await screen.findByRole('button', { name: 'Check In' }));
    expect(await screen.findByRole('button', { name: 'Check Out' })).toBeInTheDocument();

    // 2. Exceptions & Regularisations tab
    await user.click(screen.getByRole('tab', { name: 'Exceptions & Regularisations' }));
    expect(await screen.findByText('Client branch inspection')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accept exception' }));
    expect(await screen.findByText('ACCEPTED')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Approve regularisation' }));
    expect(await screen.findByText('APPROVED')).toBeInTheDocument();

    // 3. Shifts, Calendars & Periods tab
    await user.click(screen.getByRole('tab', { name: 'Shifts & Periods' }));
    await user.click(await screen.findByRole('button', { name: 'New shift' }));
    const shiftDlg = await screen.findByRole('dialog');
    await user.type(within(shiftDlg).getByLabelText(/Shift code/i), 'GEN');
    await user.click(within(shiftDlg).getByRole('button', { name: 'Save shift' }));
    expect(await screen.findByText('GEN')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Lock period' }));
    expect(await screen.findByText('Locked')).toBeInTheDocument();

    await expectNoA11yViolations(container);
  });
});
