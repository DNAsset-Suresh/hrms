import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal, useToast } from '../../components/ui';
import { ApiError } from '../../services/api';
import type { EmployeeOptionOut } from '../../services/api/employees';
import {
  initiateReviewCycle,
  setEmployeeGoals,
  submitReview,
  type KpiOut,
  type ReviewOut,
  type ReviewStatus,
} from '../../services/api/insights';

interface GoalDraftRow {
  readonly id: number;
  readonly goal_text: string;
  readonly weight_pct: string;
  readonly kpi_id: string;
}

export function GoalBuilderModal({
  employees,
  kpis,
  canReview,
  meEmployeeId,
  initialEmployeeId,
  initialCycle,
  onClose,
}: {
  readonly employees: readonly EmployeeOptionOut[];
  readonly kpis: readonly KpiOut[];
  readonly canReview: boolean;
  readonly meEmployeeId: string | null;
  readonly initialEmployeeId: string;
  readonly initialCycle: string;
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [employeeId, setEmployeeId] = useState(initialEmployeeId);
  const [cycle, setCycle] = useState(initialCycle);
  const [rows, setRows] = useState<readonly GoalDraftRow[]>([
    { id: 1, goal_text: '', weight_pct: '100', kpi_id: '' },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const weightTotal = rows.reduce((sum, r) => sum + (Number(r.weight_pct) || 0), 0);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!employeeId || !cycle.trim()) {
      setError('Employee and review cycle are required.');
      return;
    }
    if (rows.some((r) => !r.goal_text.trim())) {
      setError('Each goal requires a description.');
      return;
    }
    if (Math.abs(weightTotal - 100) > 0.001) {
      setError(`Total weight must equal 100% (currently ${weightTotal}%).`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await setEmployeeGoals({
        employee_id: employeeId,
        review_cycle_code: cycle.trim(),
        goals: rows.map((r) => ({
          goal_text: r.goal_text.trim(),
          weight_pct: Number(r.weight_pct),
          kpi_id: r.kpi_id || null,
        })),
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Cycle goals saved (100% weight)');
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Failed to save goals.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Set Cycle Goals (Exact 100% Weight)" onClose={onClose} wide>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="goal-emp">Employee</label>
          <select
            id="goal-emp"
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value)}
            disabled={!canReview && Boolean(meEmployeeId)}
          >
            {!employees.length && meEmployeeId && <option value={meEmployeeId}>My employee record</option>}
            {employees.map((emp) => (
              <option key={emp.employee_id} value={emp.employee_id}>
                {emp.display_name} ({emp.employee_number})
              </option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="goal-cycle">Review cycle</label>
          <input id="goal-cycle" value={cycle} onChange={(e) => setCycle(e.target.value)} required />
        </div>

        <div className="full">
          {rows.map((row, idx) => (
            <div
              key={row.id}
              className="grid-form"
              style={{ marginBottom: 8, paddingBottom: 8, borderBottom: '1px solid var(--line)' }}
            >
              <div className="fld">
                <label htmlFor={`goal-desc-${row.id}`}>Goal description {idx + 1}</label>
                <input
                  id={`goal-desc-${row.id}`}
                  value={row.goal_text}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, goal_text: e.target.value } : r)),
                    )
                  }
                  required
                />
              </div>
              <div className="fld">
                <label htmlFor={`goal-wt-${row.id}`}>Weight %</label>
                <input
                  id={`goal-wt-${row.id}`}
                  type="number"
                  min={1}
                  max={100}
                  value={row.weight_pct}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, weight_pct: e.target.value } : r)),
                    )
                  }
                  required
                />
              </div>
              <div className="fld">
                <label htmlFor={`goal-kpi-${row.id}`}>Linked KPI (optional)</label>
                <select
                  id={`goal-kpi-${row.id}`}
                  value={row.kpi_id}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r.id === row.id ? { ...r, kpi_id: e.target.value } : r)),
                    )
                  }
                >
                  <option value="">None</option>
                  {kpis.map((k) => (
                    <option key={k.kpi_id} value={k.kpi_id}>
                      {k.kpi_code} · {k.kpi_name}
                    </option>
                  ))}
                </select>
              </div>
              {rows.length > 1 && (
                <div className="fld" style={{ alignSelf: 'end' }}>
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
                  >
                    Remove row
                  </button>
                </div>
              )}
            </div>
          ))}
          <div className="inline" style={{ justifyContent: 'space-between', marginTop: 8 }}>
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                setRows((prev) => [
                  ...prev,
                  { id: Date.now() + prev.length, goal_text: '', weight_pct: '0', kpi_id: '' },
                ])
              }
            >
              Add goal row
            </button>
            <span className="sm">
              Total weight: <b>{weightTotal}%</b> (required: 100%)
            </span>
          </div>
        </div>

        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Goals'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function InitiateCycleModal({
  employees,
  initialEmployeeId,
  initialCycle,
  onClose,
}: {
  readonly employees: readonly EmployeeOptionOut[];
  readonly initialEmployeeId: string;
  readonly initialCycle: string;
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [employeeId, setEmployeeId] = useState(initialEmployeeId);
  const [cycle, setCycle] = useState(initialCycle);
  const [hrReviewerId, setHrReviewerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!employeeId || !cycle.trim()) {
      setError('Employee and cycle code are required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await initiateReviewCycle({
        employee_id: employeeId,
        review_cycle_code: cycle.trim(),
        hr_reviewer_employee_id: hrReviewerId || null,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast(`Initiated ${created.length} review(s)`);
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Failed to initiate review cycle.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Initiate Review Cycle" onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld full">
          <label htmlFor="init-emp">Employee</label>
          <select id="init-emp" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
            {employees.map((emp) => (
              <option key={emp.employee_id} value={emp.employee_id}>
                {emp.display_name} ({emp.employee_number})
              </option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="init-cycle">Review cycle code</label>
          <input id="init-cycle" value={cycle} onChange={(e) => setCycle(e.target.value)} required />
        </div>
        <div className="fld full">
          <label htmlFor="init-hr">HR reviewer (optional)</label>
          <select id="init-hr" value={hrReviewerId} onChange={(e) => setHrReviewerId(e.target.value)}>
            <option value="">None</option>
            {employees.map((emp) => (
              <option key={emp.employee_id} value={emp.employee_id}>
                {emp.display_name} ({emp.employee_number})
              </option>
            ))}
          </select>
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Initiating…' : 'Initiate Reviews'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SubmitReviewModal({
  review,
  employeeLabel,
  canCalibrate,
  onClose,
}: {
  readonly review: ReviewOut;
  readonly employeeLabel: string;
  readonly canCalibrate: boolean;
  readonly onClose: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [rating, setRating] = useState(review.rating != null ? String(review.rating) : '5');
  const [reviewStatus, setReviewStatus] = useState<ReviewStatus>(
    review.review_status === 'DRAFT' ? 'SUBMITTED' : review.review_status,
  );
  const [comments, setComments] = useState(review.comments ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const statusOptions: readonly ReviewStatus[] = canCalibrate
    ? ['DRAFT', 'SUBMITTED', 'CALIBRATED', 'SHARED']
    : ['DRAFT', 'SUBMITTED'];

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await submitReview(review.review_id, {
        rating: rating ? Number(rating) : null,
        comments: comments.trim() || null,
        review_status: reviewStatus,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Review updated');
      onClose();
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Failed to save review.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Review · ${employeeLabel} (${review.reviewer_type})`} onClose={onClose}>
      <form className="grid-form" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="rev-rating">Rating (1–5)</label>
          <select id="rev-rating" value={rating} onChange={(e) => setRating(e.target.value)}>
            <option value="">Unrated</option>
            {['1', '2', '3', '4', '5'].map((n) => (
              <option key={n} value={n}>{n} / 5</option>
            ))}
          </select>
        </div>
        <div className="fld">
          <label htmlFor="rev-status">Review status</label>
          <select
            id="rev-status"
            value={reviewStatus}
            onChange={(e) => setReviewStatus(e.target.value as ReviewStatus)}
          >
            {statusOptions.map((st) => (
              <option key={st} value={st}>{st}</option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="rev-comments">Comments</label>
          <textarea id="rev-comments" rows={4} value={comments} onChange={(e) => setComments(e.target.value)} />
        </div>
        {error && <div className="form-err full" role="alert">{error}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Review'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
