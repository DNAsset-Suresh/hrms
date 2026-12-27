import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { KV, Modal, Pill, useToast } from '../../components/ui';
import { ApiError, uploadFile } from '../../services/api';
import {
  applyLeave,
  attachLeaveDocument,
  readLeaveDocument,
  type HalfDaySession,
  type LeaveDocumentOut,
  type LeaveTypeOut,
} from '../../services/api/time';
import { todayIST } from '../../services/format';
import { Balances } from './LeaveBalances';

export function ApplyLeaveModal({
  leaveTypes,
  onClose,
}: {
  readonly leaveTypes: readonly LeaveTypeOut[];
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const today = todayIST();

  const [leaveTypeId, setLeaveTypeId] = useState(leaveTypes[0]?.leave_type_id ?? '');
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [halfDaySession, setHalfDaySession] = useState<HalfDaySession | ''>('');
  const [reason, setReason] = useState('');
  const [confirmLop, setConfirmLop] = useState(false);
  const [medicalFile, setMedicalFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!leaveTypeId || !reason.trim()) {
      setError('Leave type and reason are required.');
      return;
    }
    if (toDate < fromDate) {
      setError('To date must be on or after From date.');
      return;
    }
    if (halfDaySession && fromDate !== toDate) {
      setError('Half-day leave must start and end on the same date.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await applyLeave({
        leave_type_id: leaveTypeId,
        from_date: fromDate,
        to_date: toDate,
        half_day_session: halfDaySession || null,
        reason: reason.trim(),
        confirm_loss_of_pay: confirmLop,
      });
      if (medicalFile) {
        const docId = await uploadFile(medicalFile, 'medical');
        const contentType =
          medicalFile.type === 'image/jpeg' || medicalFile.type === 'image/png'
            ? medicalFile.type
            : 'application/pdf';
        await attachLeaveDocument(created.leave_request_id, {
          document_id: docId,
          is_medical: true,
          content_type: contentType,
          size_bytes: Math.max(1, medicalFile.size),
        });
      }
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Leave request submitted');
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not submit leave request.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Apply for Leave" onClose={onClose} wide>
      <Balances compact />
      <form className="grid-form" style={{ marginTop: 12 }} noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="lv-type">Leave type <span className="req">*</span></label>
          <select id="lv-type" value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)} required>
            <option value="">Select leave type…</option>
            {leaveTypes.map((lt) => (
              <option key={lt.leave_type_id} value={lt.leave_type_id}>
                {lt.leave_name} ({lt.leave_code})
              </option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="lv-half">Half-day session</label>
          <select
            id="lv-half"
            value={halfDaySession}
            onChange={(e) => setHalfDaySession(e.target.value as HalfDaySession | '')}
          >
            <option value="">Full day(s)</option>
            <option value="FIRST">First half</option>
            <option value="SECOND">Second half</option>
          </select>
        </div>
        <div className="fld">
          <label htmlFor="lv-from">From date</label>
          <input id="lv-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} required />
        </div>
        <div className="fld">
          <label htmlFor="lv-to">To date</label>
          <input id="lv-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} required />
        </div>
        <div className="fld full">
          <label htmlFor="lv-reason">Reason <span className="req">*</span></label>
          <textarea id="lv-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
        </div>
        <div className="fld full">
          <label htmlFor="lv-med">Medical certificate (RESTRICTED_MEDICAL, optional)</label>
          <input
            id="lv-med"
            type="file"
            accept=".pdf,.jpg,.jpeg,.png"
            onChange={(e) => setMedicalFile(e.target.files?.[0] ?? null)}
          />
        </div>
        <div className="fld full">
          <label className="chk">
            <input type="checkbox" checked={confirmLop} onChange={(e) => setConfirmLop(e.target.checked)} />
            <span>Confirm Loss-of-Pay (LOP) if balance is insufficient</span>
          </label>
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Submitting…' : 'Submit leave request'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function MedicalDocumentModal({ onClose }: { readonly onClose: () => void }) {
  const [docUuid, setDocUuid] = useState('');
  const [purpose, setPurpose] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<LeaveDocumentOut | null>(null);

  const handleRead = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!docUuid.trim() || purpose.trim().length < 3) {
      setError('Leave document UUID and explicit audit purpose (>= 3 chars) are required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const doc = await readLeaveDocument(docUuid.trim(), purpose.trim());
      setResult(doc);
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Access denied reading medical leave document.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Audited RESTRICTED_MEDICAL Document Access" onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleRead(e)}>
        <div className="fld full">
          <label htmlFor="med-doc-id">Leave document UUID <span className="req">*</span></label>
          <input id="med-doc-id" value={docUuid} onChange={(e) => setDocUuid(e.target.value)} required />
        </div>
        <div className="fld full">
          <label htmlFor="med-purpose">Access purpose <span className="req">*</span></label>
          <input id="med-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)} required />
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Close</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Auditing…' : 'Read medical metadata'}
          </button>
        </div>
      </form>

      {result && (
        <div style={{ marginTop: 14 }}>
          <KV
            rows={[
              ['Sensitivity Class', <Pill key="sc" kind="warn">{result.sensitivity_class}</Pill>],
              ['Document ID', <span key="doc" className="mono sm">{result.document_id}</span>],
              ['Leave Request ID', <span key="lr" className="mono sm">{result.leave_request_id}</span>],
              ['Verified At', result.verified_at ?? 'Pending verification'],
            ]}
          />
        </div>
      )}
    </Modal>
  );
}
