import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useMe } from '../../hooks/auth';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  recordInterview,
  type ApplicationOut,
  type CandidateOut,
  type InterviewOut,
  type InterviewRec,
} from '../../services/api/talent';
import { fdt } from '../../services/format';

interface InterviewsTabProps {
  readonly applications: readonly ApplicationOut[];
  readonly candidates: readonly CandidateOut[];
}

export function InterviewsTab({ applications, candidates }: InterviewsTabProps) {
  const me = useMe();
  const toast = useToast();
  const queryClient = useQueryClient();
  const interviewsQ = useGet<InterviewOut[]>('/talent/interviews');

  const [modalOpen, setModalOpen] = useState(false);
  const [applicationId, setApplicationId] = useState('');
  const [roundNo, setRoundNo] = useState('1');
  const [scheduledAt, setScheduledAt] = useState('2026-12-28T10:00');
  const [rating, setRating] = useState('4');
  const [recommendation, setRecommendation] = useState<InterviewRec>('HIRE');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const candidateLabelOfApp = (appId: string) => {
    const app = applications.find((a) => a.application_id === appId);
    const cand = app ? candidates.find((c) => c.candidate_id === app.candidate_id) : undefined;
    return cand?.full_name ?? appId;
  };

  const handleSave = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const round = Number(roundNo);
    const parsedRating = Number(rating);
    if (!applicationId || !Number.isInteger(round) || round < 1 || round > 10) {
      setError('Select an application and enter round 1–10.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await recordInterview({
        application_id: applicationId,
        round_no: round,
        scheduled_at: new Date(scheduledAt).toISOString(),
        panel_user_ids: [me.user.id],
        rating: Number.isInteger(parsedRating) ? parsedRating : null,
        recommendation,
        feedback: feedback.trim() || null,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Interview recorded');
      setModalOpen(false);
      setFeedback('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not save interview record.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Interviews & Feedback"
      actions={
        <button type="button" className="btn sm primary" onClick={() => { setError(''); setModalOpen(true); }}>
          Record interview
        </button>
      }
    >
      <Async q={interviewsQ}>
        {(rows) => (
          <Table<InterviewOut>
            rows={[...rows]}
            keyOf={(iv) => iv.interview_id}
            empty="No interview records yet."
            cols={[
              { h: 'Candidate', f: (iv) => <b>{candidateLabelOfApp(iv.application_id)}</b> },
              { h: 'Round', f: (iv) => `Round ${iv.round_no}`, num: true },
              { h: 'Scheduled', f: (iv) => fdt(iv.scheduled_at) },
              { h: 'Rating', f: (iv) => (iv.rating !== null ? `${iv.rating}/5` : '—'), num: true },
              {
                h: 'Decision',
                f: (iv) =>
                  iv.recommendation ? (
                    <Pill kind={iv.recommendation === 'HIRE' ? 'good' : 'warn'}>{iv.recommendation}</Pill>
                  ) : (
                    <Pill>Pending</Pill>
                  ),
              },
              { h: 'Feedback', f: (iv) => iv.feedback ?? '—' },
            ]}
          />
        )}
      </Async>

      {modalOpen && (
        <Modal title="Record Interview Round" onClose={() => setModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleSave(e)}>
            <div className="fld full">
              <label htmlFor="iv-app">Application <span className="req">*</span></label>
              <select id="iv-app" value={applicationId} onChange={(e) => setApplicationId(e.target.value)} required>
                <option value="">Select application…</option>
                {applications.map((a) => (
                  <option key={a.application_id} value={a.application_id}>
                    {candidateLabelOfApp(a.application_id)} ({a.application_stage})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="iv-round">Round (1–10)</label>
              <input id="iv-round" type="number" min={1} max={10} value={roundNo} onChange={(e) => setRoundNo(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="iv-sched">Scheduled at</label>
              <input
                id="iv-sched"
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
              />
            </div>
            <div className="fld">
              <label htmlFor="iv-rating">Rating (1–5)</label>
              <select id="iv-rating" value={rating} onChange={(e) => setRating(e.target.value)}>
                <option value="5">5</option>
                <option value="4">4</option>
                <option value="3">3</option>
                <option value="2">2</option>
                <option value="1">1</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="iv-rec">Recommendation</label>
              <select
                id="iv-rec"
                value={recommendation}
                onChange={(e) => setRecommendation(e.target.value as InterviewRec)}
              >
                <option value="HIRE">HIRE</option>
                <option value="HOLD">HOLD</option>
                <option value="NO_HIRE">NO_HIRE</option>
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="iv-feedback">Feedback</label>
              <textarea id="iv-feedback" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save interview'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
