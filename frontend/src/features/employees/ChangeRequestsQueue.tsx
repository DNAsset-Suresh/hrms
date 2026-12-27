import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  decideChangeRequest,
  type ChangeRequestOut,
  type ChangeRequestStatus,
} from '../../services/api/employees';
import { toQueryString } from '../../services/api/queryString';
import { fdt } from '../../services/format';

export function ChangeRequestsQueue() {
  const [statusFilter, setStatusFilter] = useState<'' | ChangeRequestStatus>('PENDING');
  const queueQuery = useGet<ChangeRequestOut[]>(
    `/employees/change-requests${toQueryString({ status: statusFilter || undefined })}`,
  );
  const runAction = useAction();

  const [rejectTarget, setRejectTarget] = useState<ChangeRequestOut | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const handleApprove = async (item: ChangeRequestOut) => {
    setErrorMessage('');
    try {
      await runAction(
        () => decideChangeRequest(item.change_request_id, { decision: 'APPROVED' }),
        'Change request approved',
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Approval blocked.');
    }
  };

  const handleRejectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    if (!rejectReason.trim()) {
      setErrorMessage('Rejection reason is required.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          decideChangeRequest(rejectTarget.change_request_id, {
            decision: 'REJECTED',
            decision_reason: rejectReason.trim(),
          }),
        'Change request rejected',
      );
      setRejectTarget(null);
      setRejectReason('');
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Rejection failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {errorMessage && (
        <div className="alert bad" role="alert">
          {errorMessage}
        </div>
      )}

      <Card
        title="Employee Profile Change Requests"
        actions={
          <select
            aria-label="Filter request status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | ChangeRequestStatus)}
          >
            <option value="">All statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="APPROVED">APPROVED</option>
            <option value="REJECTED">REJECTED</option>
          </select>
        }
      >
        <Async q={queueQuery}>
          {(rows) => (
            <Table<ChangeRequestOut>
              rows={rows}
              keyOf={(r) => r.change_request_id}
              empty="No change requests match the selected status."
              cols={[
                { h: 'Type', k: 'change_type' },
                { h: 'Employee UUID', k: 'employee_id' },
                {
                  h: 'Status',
                  f: (r) => (
                    <Pill kind={r.request_status === 'APPROVED' ? 'good' : r.request_status === 'REJECTED' ? 'bad' : 'warn'}>
                      {r.request_status}
                    </Pill>
                  ),
                },
                { h: 'Submitted', f: (r) => fdt(r.created_at) },
                { h: 'Reason', f: (r) => r.decision_reason ?? '—' },
                {
                  h: 'Actions',
                  f: (r) =>
                    r.request_status === 'PENDING' ? (
                      <div className="inline" style={{ gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => void handleApprove(r)}>
                          Approve
                        </button>
                        <button
                          type="button"
                          className="btn sm danger"
                          onClick={() => {
                            setErrorMessage('');
                            setRejectReason('');
                            setRejectTarget(r);
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    ) : null,
                },
              ]}
            />
          )}
        </Async>
      </Card>

      {rejectTarget && (
        <Modal title="Reject change request" onClose={() => setRejectTarget(null)}>
          <form className="grid-form" onSubmit={(e) => void handleRejectSubmit(e)}>
            <div className="fld full">
              <label htmlFor="emp-reject-reason">Rejection reason</label>
              <input
                id="emp-reject-reason"
                required
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
              />
            </div>
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setRejectTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn danger" disabled={busy}>
                Confirm reject
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
