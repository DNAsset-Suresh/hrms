import { useState } from 'react';
import { Async, Card, Empty, KV, Modal, Pill, Table, useToast } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { post } from '../../services/api';
import { fdate } from '../../services/format';

const CRITERIA = [
  ['relevantExperience', 'Relevant experience'],
  ['functionalKnowledge', 'Functional knowledge'],
  ['technicalKnowledge', 'Technical knowledge'],
  ['communication', 'Communication skills'],
  ['problemSolving', 'Problem-solving ability'],
  ['roleCompetencies', 'Role-specific competencies'],
  ['overallSuitability', 'Overall suitability'],
] as const;

const RECS: [string, string][] = [
  ['Recommended for Selection', 'Selected'],
  ['Recommended for Rejection', 'Unselected'],
  ['On Hold', 'Waiting'],
];

export function AssignedInterviewsPanel({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const toast = useToast();
  const act = useAction();
  const q = useGet<{ items: any[] }>('/talent/interviews/assigned');
  const [viewItem, setViewItem] = useState<any>(null);
  const [active, setActive] = useState<any>(null);
  const [ratings, setRatings] = useState<Record<string, number>>({
    relevantExperience: 3,
    functionalKnowledge: 3,
    technicalKnowledge: 3,
    communication: 3,
    problemSolving: 3,
    roleCompetencies: 3,
    overallSuitability: 3,
  });
  const [strengths, setStrengths] = useState('');
  const [improvements, setImprovements] = useState('');
  const [comments, setComments] = useState('');
  const [recommendation, setRecommendation] = useState<string>('Recommended for Selection');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active) return;
    if (!strengths.trim() || !comments.trim()) {
      toast('Please enter both strengths and written comments before submitting.');
      return;
    }
    await act(
      () =>
        post(`/talent/interviews/${active._id}/feedback`, {
          ratings,
          strengths: strengths.trim(),
          improvements: improvements.trim(),
          comments: comments.trim(),
          recommendation,
        }),
      'Interview feedback submitted to HR',
    );
    setActive(null);
    await q.refetch();
  };

  return (
    <>
      <Async q={q}>
        {(d) => {
          const items = d.items || [];
          if (!items.length && hideWhenEmpty) return null;
          return (
            <Card title={`Assigned Interviews (${items.length})`}>
              {!items.length ? (
                <Empty>No interviews are assigned to you yet. When HR schedules an interview with you, it will appear here.</Empty>
              ) : (
                <Table
                  rows={items}
                  cols={[
                    {
                      h: 'Candidate',
                      f: (iv: any) => (
                        <div>
                          <b>{iv.candidateId?.name || '—'}</b>
                          <div className="sm muted">{iv.requisitionId?.title || '—'}</div>
                        </div>
                      ),
                    },
                    {
                      h: 'Schedule',
                      f: (iv: any) => (
                        <div>
                          {iv.round} · {iv.mode}
                          <div className="sm muted">{fdate(iv.date)} {iv.startTime} ({iv.durationMins || 45}m)</div>
                        </div>
                      ),
                    },
                    {
                      h: 'Status',
                      f: (iv: any) =>
                        iv.feedback?.submittedAt ? (
                          <Pill kind="good">Submitted ({iv.feedback.overallRating}/5)</Pill>
                        ) : (
                          <Pill kind="warn">{iv.status}</Pill>
                        ),
                    },
                    {
                      h: 'Actions',
                      f: (iv: any) => (
                        <div className="inline" style={{ gap: 6 }}>
                          <button type="button" className="btn sm" onClick={() => setViewItem(iv)}>
                            View
                          </button>
                          {!iv.feedback?.submittedAt && iv.status !== 'Cancelled' ? (
                            <button
                              type="button"
                              className="btn sm primary"
                              onClick={() => {
                                setActive(iv);
                                setStrengths('');
                                setImprovements('');
                                setComments('');
                                setRecommendation('Recommended for Selection');
                              }}
                            >
                              Submit feedback
                            </button>
                          ) : (
                            <span className="sm muted">{iv.feedback?.recommendation || '—'}</span>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
              )}
            </Card>
          );
        }}
      </Async>

      {viewItem && (
        <Modal title={`Interview Details · ${viewItem.candidateId?.name || ''}`} onClose={() => setViewItem(null)}>
          <div className="stack">
            <KV
              rows={[
                ['Candidate', `${viewItem.candidateId?.name || '—'} (${viewItem.candidateId?.email || '—'})`],
                ['Position', viewItem.requisitionId?.title || '—'],
                ['Experience', viewItem.candidateId?.experienceLabel || '—'],
                [
                  'Current Role',
                  `${String(viewItem.candidateId?.currentDesignation || '—').replace(/^[•·\s]+/, '')}${
                    viewItem.candidateId?.currentCompany
                      ? ` at ${String(viewItem.candidateId.currentCompany).replace(/^[•·\s]+/, '')}`
                      : ''
                  }`,
                ],
                ['Skills', viewItem.candidateId?.skills?.length ? viewItem.candidateId.skills.join(', ') : '—'],
                [
                  'Education',
                  viewItem.candidateId?.education?.length ? (
                    <div style={{ display: 'grid', gap: 4 }}>
                      {viewItem.candidateId.education.map((ed: string, idx: number) => (
                        <div key={idx}>{String(ed).replace(/^[•·\s]+/, '')}</div>
                      ))}
                    </div>
                  ) : (
                    '—'
                  ),
                ],
                ['Schedule', `${viewItem.round} · ${viewItem.mode} · ${fdate(viewItem.date)} at ${viewItem.startTime} (${viewItem.durationMins || 45}m IST)`],
                ['Meeting Link / Location', viewItem.mode === 'Online' ? (viewItem.meetingLink || '—') : (viewItem.location || '—')],
                ['Instructions', viewItem.instructions || '—'],
                ['Status', <Pill key="st">{viewItem.status}</Pill>],
              ]}
            />
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setViewItem(null)}>Close</button>
              {!viewItem.feedback?.submittedAt && viewItem.status !== 'Cancelled' && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    const target = viewItem;
                    setViewItem(null);
                    setActive(target);
                    setStrengths('');
                    setImprovements('');
                    setComments('');
                    setRecommendation('Recommended for Selection');
                  }}
                >
                  Submit feedback
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}

      {active && (
        <Modal title={`Interview Feedback · ${active.candidateId?.name || ''}`} wide onClose={() => setActive(null)}>
          <form className="stack" onSubmit={submit}>
            <div className="sm muted">
              {active.requisitionId?.title} · {active.round} round · Experience: {active.candidateId?.experienceLabel || 'N/A'}
            </div>
            <div className="grid-form">
              {CRITERIA.map(([k, label]) => (
                <div className="fld" key={k}>
                  <label>{label} (1–5)</label>
                  <select
                    value={ratings[k]}
                    onChange={(e) => setRatings({ ...ratings, [k]: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
              ))}
              <div className="fld">
                <label>Recommendation <span className="req">*</span></label>
                <select value={recommendation} onChange={(e) => setRecommendation(e.target.value)}>
                  {RECS.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
                </select>
              </div>
              <div className="fld full">
                <label>Candidate Strengths <span className="req">*</span></label>
                <textarea required rows={2} value={strengths} onChange={(e) => setStrengths(e.target.value)} />
              </div>
              <div className="fld full">
                <label>Areas for Improvement</label>
                <textarea rows={2} value={improvements} onChange={(e) => setImprovements(e.target.value)} />
              </div>
              <div className="fld full">
                <label>Overall Interview Comments <span className="req">*</span></label>
                <textarea required rows={2} value={comments} onChange={(e) => setComments(e.target.value)} />
              </div>
            </div>
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setActive(null)}>Cancel</button>
              <button type="submit" className="btn primary">Submit Feedback to HR</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
