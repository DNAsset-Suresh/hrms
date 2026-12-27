import { useQueries } from '@tanstack/react-query';
import { ApiError } from '../../services/api';
import { listChangeRequests, listEmployeeOptions, listEmployees } from '../../services/api/employees';
import { listPendingSops } from '../../services/api/insights';
import { listMyPayslips, type PayslipOut } from '../../services/api/payroll';
import { listProbationAlerts, listRequisitions, type ProbationAlertOut } from '../../services/api/talent';
import { listAttendanceRecords, listLeaveRequests, listRegularisations } from '../../services/api/time';
import { todayIST } from '../../services/format';
import type { Me } from '../../types';

async function safeList<T>(enabled: boolean, fn: () => Promise<T[]>): Promise<T[]> {
  if (!enabled) return [];
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return [];
    }
    throw err;
  }
}

export interface DashboardSnapshot {
  readonly headcount: number;
  readonly punchedInToday: number;
  readonly onLeaveTodayCount: number;
  readonly pendingLeaveCount: number;
  readonly pendingRegCount: number;
  readonly pendingChangeCount: number;
  readonly pendingApprovalsTotal: number;
  readonly openRequisitionsCount: number;
  readonly joinersThisMonth: number;
  readonly noticeEmployees: readonly { readonly code: string; readonly name: string; readonly lwd: string }[];
  readonly probationAlerts: readonly ProbationAlertOut[];
  readonly pendingSopCount: number;
  readonly latestPayslip: PayslipOut | null;
}

export interface UseDashboardResult {
  readonly isLoading: boolean;
  readonly error: unknown;
  readonly snapshot: DashboardSnapshot;
}

/** Loads role-scoped Dashboard metrics exclusively from FastAPI v1 endpoints. */
export function useDashboardData(me: Me): UseDashboardResult {
  const today = todayIST();
  const monthPrefix = today.slice(0, 7);
  const isHr = me.user.role === 'hr';
  const isManagerOrHr = me.user.role !== 'employee';
  const isStaff = me.user.role === 'employee';
  const hasEmployee = Boolean(me.employee?.id);

  const [optQ, fullQ, attQ, leaveQ, regQ, chgQ, reqQ, probQ, sopQ, slipQ] = useQueries({
    queries: [
      { queryKey: ['api', 'dash', 'emp-opt'], queryFn: () => safeList(isManagerOrHr, () => listEmployeeOptions()), enabled: isManagerOrHr },
      { queryKey: ['api', 'dash', 'emp-full'], queryFn: () => safeList(isHr, () => listEmployees()), enabled: isHr },
      {
        queryKey: ['api', 'dash', 'att', today, isStaff ? me.employee?.id : 'all'],
        queryFn: () => safeList(true, () => listAttendanceRecords({ employee_id: isStaff ? me.employee?.id : undefined, from_date: today, to_date: today })),
      },
      { queryKey: ['api', 'dash', 'leave'], queryFn: () => safeList(true, () => listLeaveRequests()) },
      { queryKey: ['api', 'dash', 'reg'], queryFn: () => safeList(isManagerOrHr, () => listRegularisations({ request_status: 'PENDING' })), enabled: isManagerOrHr },
      { queryKey: ['api', 'dash', 'chg'], queryFn: () => safeList(isHr, () => listChangeRequests({ status: 'PENDING' })), enabled: isHr },
      { queryKey: ['api', 'dash', 'req'], queryFn: () => safeList(isHr, () => listRequisitions()), enabled: isHr },
      { queryKey: ['api', 'dash', 'prob'], queryFn: () => safeList(isHr, () => listProbationAlerts()), enabled: isHr },
      { queryKey: ['api', 'dash', 'sop'], queryFn: () => safeList(true, () => listPendingSops()) },
      { queryKey: ['api', 'dash', 'slips'], queryFn: () => safeList(hasEmployee, () => listMyPayslips()), enabled: hasEmployee },
    ],
  });

  const isLoading = [optQ, fullQ, attQ, leaveQ, regQ, chgQ, reqQ, probQ, sopQ, slipQ].some((q) => q.isLoading);
  const error = [optQ, fullQ, attQ, leaveQ, regQ, chgQ, reqQ, probQ, sopQ, slipQ].find((q) => q.error)?.error ?? null;

  const options = optQ.data ?? [];
  const fullEmployees = fullQ.data ?? [];
  const attendance = attQ.data ?? [];
  const leaves = leaveQ.data ?? [];
  const regs = regQ.data ?? [];
  const changes = chgQ.data ?? [];
  const reqs = reqQ.data ?? [];
  const probAlerts = probQ.data ?? [];
  const sops = sopQ.data ?? [];
  const payslips = slipQ.data ?? [];

  const punchedEmployees = new Set(attendance.filter((r) => Boolean(r.check_in_at)).map((r) => r.employee_id));
  const onLeaveTodayCount = leaves.filter(
    (l) => l.request_status === 'APPROVED' && l.from_date <= today && l.to_date >= today,
  ).length;
  const pendingLeaveCount = leaves.filter(
    (l) => l.request_status === 'PENDING' || l.request_status === 'RECOMMENDED',
  ).length;
  const pendingReqs = reqs.filter((r) => r.requisition_status === 'PENDING_APPROVAL').length;
  const openRequisitionsCount = reqs.filter((r) => r.requisition_status === 'OPEN').length;
  const joinersThisMonth = fullEmployees.filter((e) => e.joining_date.startsWith(monthPrefix)).length;
  const noticeEmployees = fullEmployees
    .filter((e) => e.employee_status === 'ON_NOTICE')
    .map((e) => ({
      code: e.employee_number,
      name: `${e.first_name}${e.last_name ? ` ${e.last_name}` : ''}`,
      lwd: e.separation_date ?? '',
    }));

  const headcount = isHr
    ? Math.max(fullEmployees.length, options.length)
    : isManagerOrHr
      ? Math.max(me.directReports, options.length)
      : 1;

  return {
    isLoading,
    error,
    snapshot: {
      headcount,
      punchedInToday: punchedEmployees.size,
      onLeaveTodayCount,
      pendingLeaveCount,
      pendingRegCount: regs.length,
      pendingChangeCount: changes.length,
      pendingApprovalsTotal: pendingLeaveCount + regs.length + changes.length + pendingReqs,
      openRequisitionsCount,
      joinersThisMonth,
      noticeEmployees,
      probationAlerts: probAlerts,
      pendingSopCount: sops.length,
      latestPayslip: payslips[0] ?? null,
    },
  };
}
