import type { EmployeeOptionOut } from '../../services/api/employees';
import type { ReviewOut } from '../../services/api/insights';
import type { AttendanceRecordOut, LeaveRequestOut, RegularisationOut } from '../../services/api/time';

export interface TeamMemberSummaryRow {
  readonly employeeId: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
  readonly presentDays: number;
  readonly halfDays: number;
  readonly leaveDays: number;
  readonly reviewCount: number;
}

export interface TeamScheduleLeaveRow {
  readonly leaveRequestId: string;
  readonly employeeName: string;
  readonly employeeCode: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly status: string;
}

export interface TeamReportSummary {
  readonly teamSize: number;
  readonly presentCount: number;
  readonly pendingRegCount: number;
  readonly approvedLeaveDays: number;
  readonly pendingLeaveCount: number;
  readonly reviewCount: number;
  readonly upcomingLeaves: readonly TeamScheduleLeaveRow[];
  readonly members: readonly TeamMemberSummaryRow[];
}

function inDateRange(isoDate: string, from: string, to: string): boolean {
  return isoDate >= from && isoDate <= to;
}

/** Aggregates visible FastAPI employee, attendance, leave, and review collections into a team summary. */
export function buildTeamReportSummary(params: {
  readonly employees: readonly EmployeeOptionOut[];
  readonly records: readonly AttendanceRecordOut[];
  readonly regularisations: readonly RegularisationOut[];
  readonly leaves: readonly LeaveRequestOut[];
  readonly reviews: readonly ReviewOut[];
  readonly from: string;
  readonly to: string;
  readonly today: string;
}): TeamReportSummary {
  const { employees, records, regularisations, leaves, reviews, from, to, today } = params;
  const empById = new Map(employees.map((e) => [e.employee_id, e]));

  const presentByEmp = new Map<string, number>();
  const halfByEmp = new Map<string, number>();
  let presentCount = 0;

  for (const rec of records) {
    if (!inDateRange(rec.work_date, from, to)) continue;
    const status = rec.day_status.toUpperCase();
    if (status === 'HALF_DAY') {
      halfByEmp.set(rec.employee_id, (halfByEmp.get(rec.employee_id) ?? 0) + 1);
    } else if (status === 'PRESENT' || status === 'LATE' || rec.check_in_at) {
      presentByEmp.set(rec.employee_id, (presentByEmp.get(rec.employee_id) ?? 0) + 1);
      presentCount += 1;
    }
  }

  const leaveDaysByEmp = new Map<string, number>();
  let approvedLeaveDays = 0;
  let pendingLeaveCount = 0;
  const upcomingLeaves: TeamScheduleLeaveRow[] = [];

  const horizon = new Date(`${today}T00:00:00Z`);
  horizon.setUTCDate(horizon.getUTCDate() + 7);
  const plus7 = horizon.toISOString().slice(0, 10);

  for (const lv of leaves) {
    if (lv.request_status === 'PENDING' || lv.request_status === 'RECOMMENDED') {
      pendingLeaveCount += 1;
    }
    if (lv.request_status === 'APPROVED') {
      if (lv.to_date >= from && lv.from_date <= to) {
        const days = Number(lv.days_requested) || 0;
        approvedLeaveDays += days;
        leaveDaysByEmp.set(lv.employee_id, (leaveDaysByEmp.get(lv.employee_id) ?? 0) + days);
      }
      if (lv.to_date >= today && lv.from_date <= plus7) {
        const emp = empById.get(lv.employee_id);
        upcomingLeaves.push({
          leaveRequestId: lv.leave_request_id,
          employeeName: emp?.display_name ?? lv.employee_id,
          employeeCode: emp?.employee_number ?? '',
          fromDate: lv.from_date,
          toDate: lv.to_date,
          status: lv.request_status,
        });
      }
    }
  }

  const reviewByEmp = new Map<string, number>();
  for (const rev of reviews) {
    reviewByEmp.set(rev.employee_id, (reviewByEmp.get(rev.employee_id) ?? 0) + 1);
  }

  const pendingRegCount = regularisations.filter((r) => r.request_status === 'PENDING').length;

  const members: TeamMemberSummaryRow[] = employees.map((emp) => ({
    employeeId: emp.employee_id,
    code: emp.employee_number,
    name: emp.display_name,
    status: emp.employee_status,
    presentDays: presentByEmp.get(emp.employee_id) ?? 0,
    halfDays: halfByEmp.get(emp.employee_id) ?? 0,
    leaveDays: leaveDaysByEmp.get(emp.employee_id) ?? 0,
    reviewCount: reviewByEmp.get(emp.employee_id) ?? 0,
  }));

  return {
    teamSize: employees.length,
    presentCount,
    pendingRegCount,
    approvedLeaveDays,
    pendingLeaveCount,
    reviewCount: reviews.length,
    upcomingLeaves,
    members,
  };
}
