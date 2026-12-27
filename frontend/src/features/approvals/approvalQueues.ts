import type { ChangeRequestOut, EmployeeOptionOut } from '../../services/api/employees';
import { decideChangeRequest } from '../../services/api/employees';
import type { RoleMappingOut } from '../../services/api/governance';
import { approveRoleMapping, rejectRoleMapping } from '../../services/api/governance';
import type { LifecycleEventOut } from '../../services/api/lifecycle';
import { decideLifecycleStep } from '../../services/api/lifecycle';
import type { RequisitionOut } from '../../services/api/talent';
import { decideRequisitionStep } from '../../services/api/talent';
import type { LeaveRequestOut, RegularisationOut } from '../../services/api/time';
import { decideLeave, decideRegularisation, recommendLeave } from '../../services/api/time';

export type ApprovalKind =
  | 'leave'
  | 'regularisation'
  | 'change_request'
  | 'requisition'
  | 'lifecycle'
  | 'role_mapping';

export interface ApprovalItem {
  readonly key: string;
  readonly id: string;
  readonly kind: ApprovalKind;
  readonly requesterName: string;
  readonly requesterCode: string;
  readonly summary: string;
  readonly detail: string;
  readonly submittedAt: string;
  readonly status: string;
  readonly isPending: boolean;
  readonly canRecommend: boolean;
}

export interface ApprovalQueueSources {
  readonly employees: readonly EmployeeOptionOut[];
  readonly leaves: readonly LeaveRequestOut[];
  readonly regularisations: readonly RegularisationOut[];
  readonly changeRequests: readonly ChangeRequestOut[];
  readonly requisitions: readonly RequisitionOut[];
  readonly lifecycleEvents: readonly LifecycleEventOut[];
  readonly roleMappings: readonly RoleMappingOut[];
}

function empInfo(employees: readonly EmployeeOptionOut[], employeeId: string): { name: string; code: string } {
  const emp = employees.find((e) => e.employee_id === employeeId);
  return emp ? { name: emp.display_name, code: emp.employee_number } : { name: employeeId, code: '' };
}

/** Normalizes heterogeneous FastAPI pending/decided records into unified approval queue rows. */
export function normalizeApprovalItems(src: ApprovalQueueSources): ApprovalItem[] {
  const items: ApprovalItem[] = [];

  for (const lv of src.leaves) {
    const req = empInfo(src.employees, lv.employee_id);
    items.push({
      key: `leave-${lv.leave_request_id}`,
      id: lv.leave_request_id,
      kind: 'leave',
      requesterName: req.name,
      requesterCode: req.code,
      summary: `${lv.from_date} -> ${lv.to_date} (${lv.days_requested}d)`,
      detail: lv.reason ?? (lv.is_loss_of_pay ? 'Loss of pay leave' : ''),
      submittedAt: lv.from_date,
      status: lv.request_status,
      isPending: lv.request_status === 'PENDING' || lv.request_status === 'RECOMMENDED',
      canRecommend: lv.request_status === 'PENDING',
    });
  }

  for (const reg of src.regularisations) {
    items.push({
      key: `reg-${reg.regularisation_id}`,
      id: reg.regularisation_id,
      kind: 'regularisation',
      requesterName: 'Attendance Record',
      requesterCode: reg.attendance_record_id.slice(0, 8),
      summary: reg.reason,
      detail: `${reg.requested_in_at ?? '—'} -> ${reg.requested_out_at ?? '—'}`,
      submittedAt: reg.requested_in_at ?? reg.requested_out_at ?? '',
      status: reg.request_status,
      isPending: reg.request_status === 'PENDING',
      canRecommend: false,
    });
  }

  for (const chg of src.changeRequests) {
    const req = empInfo(src.employees, chg.employee_id);
    items.push({
      key: `chg-${chg.change_request_id}`,
      id: chg.change_request_id,
      kind: 'change_request',
      requesterName: req.name,
      requesterCode: req.code,
      summary: chg.change_type,
      detail: chg.decision_reason ?? (chg.evidence_document_id ? 'Evidence attached' : ''),
      submittedAt: chg.created_at,
      status: chg.request_status,
      isPending: chg.request_status === 'PENDING',
      canRecommend: false,
    });
  }

  for (const r of src.requisitions) {
    const req = empInfo(src.employees, r.hiring_manager_employee_id);
    items.push({
      key: `req-${r.requisition_id}`,
      id: r.requisition_id,
      kind: 'requisition',
      requesterName: req.name,
      requesterCode: req.code,
      summary: `${r.requisition_reference} (${r.headcount} HC · ${r.reason})`,
      detail: `Branch ${r.branch_id}`,
      submittedAt: '',
      status: r.requisition_status,
      isPending: r.requisition_status === 'PENDING_APPROVAL',
      canRecommend: false,
    });
  }

  for (const ev of src.lifecycleEvents) {
    const req = empInfo(src.employees, ev.employee_id);
    items.push({
      key: `life-${ev.lifecycle_event_id}`,
      id: ev.lifecycle_event_id,
      kind: 'lifecycle',
      requesterName: req.name,
      requesterCode: req.code,
      summary: `${ev.event_type} · ${ev.effective_date}`,
      detail: ev.reason ?? '',
      submittedAt: ev.effective_date,
      status: ev.event_status,
      isPending: ev.event_status === 'PENDING_APPROVAL',
      canRecommend: false,
    });
  }

  for (const rm of src.roleMappings) {
    items.push({
      key: `map-${rm.role_mapping_id}`,
      id: rm.role_mapping_id,
      kind: 'role_mapping',
      requesterName: rm.designation_code,
      requesterCode: rm.unit_type,
      summary: `${rm.role_code ?? rm.shared_role_id} (${rm.scope_code})`,
      detail: `Allowed: ${rm.allowed_classes.join(', ')}`,
      submittedAt: rm.valid_from ?? '',
      status: rm.mapping_status,
      isPending: rm.mapping_status === 'PENDING',
      canRecommend: false,
    });
  }

  return items;
}

/** Dispatches an Approve / Reject / Recommend decision to the matching FastAPI endpoint. */
export async function dispatchApprovalAction(
  item: ApprovalItem,
  action: 'APPROVE' | 'REJECT' | 'RECOMMEND',
  reason: string,
): Promise<void> {
  if (item.kind === 'leave') {
    if (action === 'RECOMMEND') {
      await recommendLeave(item.id, { decision: 'RECOMMENDED', comment: reason || null });
      return;
    }
    await decideLeave(item.id, {
      decision: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      comment: reason || null,
    });
    return;
  }

  if (item.kind === 'regularisation') {
    await decideRegularisation(item.id, {
      decision: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      note: reason || null,
    });
    return;
  }

  if (item.kind === 'change_request') {
    await decideChangeRequest(item.id, {
      decision: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      decision_reason: reason || undefined,
    });
    return;
  }

  if (item.kind === 'requisition') {
    await decideRequisitionStep(item.id, 1, {
      decision: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      reason: reason || null,
    });
    return;
  }

  if (item.kind === 'lifecycle') {
    await decideLifecycleStep(item.id, 1, {
      decision: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      reason: reason || 'Decision recorded from Approvals queue',
    });
    return;
  }

  await (action === 'REJECT' ? rejectRoleMapping(item.id) : approveRoleMapping(item.id));
}
