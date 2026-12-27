import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  decideRegularisation,
  reviewAttendanceException,
  submitRegularisation,
  type AttendanceExceptionOut,
  type AttendanceRecordOut,
  type RegularisationOut,
} from '../../services/api/time';

interface ExceptionsAndRegularisationsPanelProps {
  readonly canReview: boolean;
  readonly records: readonly AttendanceRecordOut[];
}

export function ExceptionsAndRegularisationsPanel({
  canReview,
  records,
}: ExceptionsAndRegularisationsPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const exceptionsQ = useGet<AttendanceExceptionOut[]>(canReview ? '/attendance/exceptions' : null);
  const regularisationsQ = useGet<RegularisationOut[]>('/attendance/regularisations');

  const [regModalOpen, setRegModalOpen] = useState(false);
  const [recordId, setRecordId] = useState('');
  const [requestedIn, setRequestedIn] = useState('2026-12-27T09:30');
  const [requestedOut, setRequestedOut] = useState('2026-12-27T18:30');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const handleReviewException = async (exceptionId: string, reviewStatus: 'ACCEPTED' | 'REJECTED') => {
    setActionError('');
    try {
      await reviewAttendanceException(exceptionId, {
        review_status: reviewStatus,
        review_note: reviewStatus === 'ACCEPTED' ? 'Verified' : 'Rejected by reviewer',
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(`Exception ${reviewStatus.toLowerCase()}`);
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not review exception.');
    }
  };

  const handleDecideReg = async (regularisationId: string, decision: 'APPROVED' | 'REJECTED') => {
    setActionError('');
    try {
      await decideRegularisation(regularisationId, { decision });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(`Regularisation ${decision.toLowerCase()}`);
    } catch (ex: unknown) {
      setActionError(ex instanceof ApiError ? ex.message : 'Could not decide regularisation.');
    }
  };

  const handleSubmitReg = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!recordId || !reason.trim()) {
      setError('Select an attendance record and provide a reason.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await submitRegularisation({
        attendance_record_id: recordId,
        requested_in_at: requestedIn ? new Date(requestedIn).toISOString() : null,
        requested_out_at: requestedOut ? new Date(requestedOut).toISOString() : null,
        reason: reason.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Regularisation submitted');
      setRegModalOpen(false);
      setReason('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not submit regularisation.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {actionError && <div className="form-err" role="alert">{actionError}</div>}

      {canReview && (
        <Card title="Attendance Exceptions Queue">
          <Async q={exceptionsQ}>
            {(rows) => (
              <Table<AttendanceExceptionOut>
                rows={[...rows]}
                keyOf={(ex) => ex.exception_id}
                empty="No attendance exceptions flagged."
                cols={[
                  { h: 'Type', f: (ex) => <b>{ex.exception_type}</b> },
                  { h: 'Record ID', f: (ex) => <span className="mono sm">{ex.attendance_record_id}</span> },
                  { h: 'Status', f: (ex) => <Pill>{ex.review_status}</Pill> },
                  { h: 'Note', f: (ex) => ex.review_note ?? '—' },
                  {
                    h: 'Actions',
                    f: (ex) =>
                      ex.review_status === 'OPEN' ? (
                        <div className="inline">
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={() => void handleReviewException(ex.exception_id, 'ACCEPTED')}
                          >
                            Accept exception
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => void handleReviewException(ex.exception_id, 'REJECTED')}
                          >
                            Reject exception
                          </button>
                        </div>
                      ) : (
                        <span className="sm muted">Reviewed</span>
                      ),
                  },
                ]}
              />
            )}
          </Async>
        </Card>
      )}

      <Card
        title="Regularisation Requests"
        actions={
          <button type="button" className="btn sm primary" onClick={() => { setError(''); setRegModalOpen(true); }}>
            Request regularisation
          </button>
        }
      >
        <Async q={regularisationsQ}>
          {(rows) => (
            <Table<RegularisationOut>
              rows={[...rows]}
              keyOf={(r) => r.regularisation_id}
              empty="No attendance regularisation requests."
              cols={[
                { h: 'Record ID', f: (r) => <span className="mono sm">{r.attendance_record_id}</span> },
                { h: 'Reason', f: (r) => r.reason },
                { h: 'Status', f: (r) => <Pill>{r.request_status}</Pill> },
                {
                  h: 'Actions',
                  f: (r) =>
                    canReview && r.request_status === 'PENDING' ? (
                      <div className="inline">
                        <button
                          type="button"
                          className="btn sm primary"
                          onClick={() => void handleDecideReg(r.regularisation_id, 'APPROVED')}
                        >
                          Approve regularisation
                        </button>
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => void handleDecideReg(r.regularisation_id, 'REJECTED')}
                        >
                          Reject regularisation
                        </button>
                      </div>
                    ) : (
                      <span className="sm muted">—</span>
                    ),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      {regModalOpen && (
        <Modal title="Request Attendance Regularisation" onClose={() => setRegModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleSubmitReg(e)}>
            <div className="fld full">
              <label htmlFor="reg-rec">Attendance record <span className="req">*</span></label>
              <select id="reg-rec" value={recordId} onChange={(e) => setRecordId(e.target.value)} required>
                <option value="">Select date…</option>
                {records.map((rec) => (
                  <option key={rec.attendance_record_id} value={rec.attendance_record_id}>
                    {rec.work_date} ({rec.day_status})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="reg-in">Requested Check-In</label>
              <input id="reg-in" type="datetime-local" value={requestedIn} onChange={(e) => setRequestedIn(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="reg-out">Requested Check-Out</label>
              <input id="reg-out" type="datetime-local" value={requestedOut} onChange={(e) => setRequestedOut(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="reg-reason">Reason <span className="req">*</span></label>
              <textarea id="reg-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setRegModalOpen(false)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Submitting…' : 'Submit regularisation'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
