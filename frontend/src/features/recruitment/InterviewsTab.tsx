import { useState } from 'react';
import { Async, Card, Confirm, KV, Modal, Pill, Table, useToast } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { useEmployeeOptions } from '../../hooks/options';
import { del, patch, post } from '../../services/api';
import { fdate } from '../../services/format';

const ROUNDS = ['HR', 'Technical', 'Manager', 'Final'] as const;
const MODES = ['Online', 'Offline', 'Telephone'] as const;

export function InterviewsTab({ onDecisionMade }: { onDecisionMade?: () => void }) {
  const toast = useToast();
  const act = useAction();
  const emps = useEmployeeOptions();
  const candsQ = useGet<{ items: any[] }>('/talent/candidates');
  const ivQ = useGet<{ items: any[] }>('/talent/interviews');

  const [showSchedule, setShowSchedule] = useState(false);
  const [sched, setSched] = useState({
    candidateId: '',
    assignedManagerId: '',
    round: 'Manager',
    date: '',
    startTime: '10:30',
    durationMins: 45,
    mode: 'Online',
    meetingLink: '',
    location: '',
    instructions: '',
    remarks: '',
  });

  const [decisionTarget, setDecisionTarget] = useState<any>(null);
  const [viewTarget, setViewTarget] = useState<any>(null);
  const [editTarget, setEditTarget] = useState<any>(null);
  const [editForm, setEditForm] = useState<any>(null);
  const [deleteTarget, setDeleteTarget] = useState<any>(null);
  const [decisionStatus, setDecisionStatus] = useState<'Selected' | 'Rejected' | 'On Hold' | 'Next Round'>('Selected');
  const [decisionRemarks, setDecisionRemarks] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');

  const eligibleCands = (candsQ.data?.items || []).filter((c: any) => c.stage !== 'Hired');

  const handleSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sched.candidateId || !sched.assignedManagerId || !sched.date || !sched.startTime) {
      toast('Please fill candidate, interviewer, date, and start time.');
      return;
    }
    const res = await act(() => post<any>('/talent/interviews', sched), 'Interview scheduled');
    if (res?.conflictWarning) toast(res.conflictWarning);
    setShowSchedule(false);
    setSched({
      candidateId: '',
      assignedManagerId: '',
      round: 'Manager',
      date: '',
      startTime: '10:30',
      durationMins: 45,
      mode: 'Online',
      meetingLink: '',
      location: '',
      instructions: '',
      remarks: '',
    });
    await ivQ.refetch();
    onDecisionMade?.();
  };

  const openDecision = (iv: any) => {
    const title = iv.requisitionId?.title || 'Position';
    const name = iv.candidateId?.name || 'Candidate';
    setDecisionTarget(iv);
    setDecisionStatus('Selected');
    setDecisionRemarks('');
    setSendEmail(true);
    setEmailSubject(`Selection Confirmation – ${title}`);
    setEmailBody(
      `Dear ${name},\n\nWe are pleased to inform you that you have been selected for the position of ${title}.\n\nOur HR team will contact you regarding the offer letter, joining date, and onboarding formalities.\n\nCongratulations!\n\nRegards,\nHR Department`,
    );
  };

  const handleDecision = async () => {
    if (!decisionTarget) return;
    await act(
      () =>
        post(`/talent/interviews/${decisionTarget._id}/decision`, {
          status: decisionStatus,
          remarks: decisionRemarks,
          sendEmail,
          emailSubject,
          emailBody,
        }),
      `Decision saved: ${decisionStatus}`,
    );
    setDecisionTarget(null);
    await ivQ.refetch();
    await candsQ.refetch();
    onDecisionMade?.();
  };

  return (
    <div className="stack">
      <Card
        title="Interview schedule & feedback"
        actions={
          <button type="button" className="btn sm primary" onClick={() => setShowSchedule(true)}>
            + Schedule interview
          </button>
        }
      >
        <Async q={ivQ}>
          {(d) => (
            <Table
              rows={d.items || []}
              empty="No interviews scheduled yet. Click '+ Schedule interview' to assign an interviewer."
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
                  h: 'Round & Schedule',
                  f: (iv: any) => (
                    <div>
                      <b>{iv.round}</b> · {iv.mode}
                      <div className="sm muted">{fdate(iv.date)} at {iv.startTime} ({iv.durationMins}m)</div>
                    </div>
                  ),
                },
                {
                  h: 'Interviewer',
                  f: (iv: any) => (
                    <div>
                      <b>{iv.assignedManagerId?.name || '—'}</b>
                      <div className="sm muted">{iv.assignedManagerId?.code || ''}</div>
                    </div>
                  ),
                },
                {
                  h: 'Status',
                  f: (iv: any) => (
                    <div className="inline" style={{ gap: 6 }}>
                      <Pill>{iv.status}</Pill>
                      {iv.hrDecision?.status && <Pill kind="good">HR: {iv.hrDecision.status}</Pill>}
                    </div>
                  ),
                },
                {
                  h: 'Manager Feedback',
                  f: (iv: any) =>
                    iv.feedback?.submittedAt ? (
                      <div>
                        <Pill kind={/Selection/i.test(iv.feedback.recommendation) ? 'good' : /Rejection/i.test(iv.feedback.recommendation) ? 'bad' : 'warn'}>
                          {iv.feedback.recommendation}
                        </Pill>
                        <div className="sm muted">Rating: {iv.feedback.overallRating}/5</div>
                      </div>
                    ) : (
                      <span className="sm muted">Pending</span>
                    ),
                },
                {
                  h: 'Actions',
                  f: (iv: any) => (
                    <div className="inline" style={{ gap: 6 }}>
                      <button type="button" className="btn sm" onClick={() => setViewTarget(iv)}>
                        View
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setEditTarget(iv);
                          setEditForm({
                            assignedManagerId: iv.assignedManagerId?._id || iv.assignedManagerId || '',
                            round: iv.round || 'Manager',
                            date: iv.date || '',
                            startTime: iv.startTime || '10:30',
                            durationMins: iv.durationMins || 45,
                            mode: iv.mode || 'Online',
                            meetingLink: iv.meetingLink || '',
                            location: iv.location || '',
                            status: iv.status || 'Scheduled',
                            instructions: iv.instructions || '',
                            remarks: iv.remarks || '',
                          });
                        }}
                      >
                        Edit
                      </button>
                      {iv.status !== 'Cancelled' && (
                        <button type="button" className="btn sm primary" onClick={() => openDecision(iv)}>
                          {iv.hrDecision?.status ? 'Decision' : 'Confirm decision'}
                        </button>
                      )}
                      <button type="button" className="btn sm ghost" onClick={() => setDeleteTarget(iv)}>
                        Delete
                      </button>
                    </div>
                  ),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      {showSchedule && (
        <Modal title="Schedule interview" onClose={() => setShowSchedule(false)} wide>
          <form className="stack" onSubmit={handleSchedule}>
            <div className="grid-form">
              <div className="fld">
                <label>Candidate <span className="req">*</span></label>
                <select required value={sched.candidateId} onChange={(e) => setSched({ ...sched, candidateId: e.target.value })}>
                  <option value="">Select candidate…</option>
                  {eligibleCands.map((c: any) => (
                    <option key={c._id} value={c._id}>
                      {c.name} · {c.requisitionId?.title || ''} ({c.stage})
                    </option>
                  ))}
                </select>
              </div>
              <div className="fld">
                <label>Assigned Manager / Interviewer <span className="req">*</span></label>
                <select required value={sched.assignedManagerId} onChange={(e) => setSched({ ...sched, assignedManagerId: e.target.value })}>
                  <option value="">Select employee…</option>
                  {(emps.items || []).map((e: any) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.code}) — {e.dept}
                    </option>
                  ))}
                </select>
              </div>
              <div className="fld">
                <label>Interview Round</label>
                <select value={sched.round} onChange={(e) => setSched({ ...sched, round: e.target.value })}>
                  {ROUNDS.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              <div className="fld">
                <label>Mode</label>
                <select value={sched.mode} onChange={(e) => setSched({ ...sched, mode: e.target.value })}>
                  {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div className="fld">
                <label>Date <span className="req">*</span></label>
                <input required type="date" value={sched.date} onChange={(e) => setSched({ ...sched, date: e.target.value })} />
              </div>
              <div className="fld">
                <label>Start Time (IST) <span className="req">*</span></label>
                <input required type="time" value={sched.startTime} onChange={(e) => setSched({ ...sched, startTime: e.target.value })} />
              </div>
              <div className="fld">
                <label>Duration (minutes)</label>
                <input type="number" min={15} max={240} value={sched.durationMins} onChange={(e) => setSched({ ...sched, durationMins: Number(e.target.value) })} />
              </div>
              {sched.mode === 'Online' ? (
                <div className="fld">
                  <label>Meeting Link</label>
                  <input placeholder="https://meet.google.com/..." value={sched.meetingLink} onChange={(e) => setSched({ ...sched, meetingLink: e.target.value })} />
                </div>
              ) : (
                <div className="fld">
                  <label>Location / Phone</label>
                  <input value={sched.location} onChange={(e) => setSched({ ...sched, location: e.target.value })} />
                </div>
              )}
              <div className="fld full">
                <label>Instructions for Candidate</label>
                <textarea rows={2} value={sched.instructions} onChange={(e) => setSched({ ...sched, instructions: e.target.value })} />
              </div>
            </div>
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setShowSchedule(false)}>Cancel</button>
              <button type="submit" className="btn primary">Schedule &amp; Notify</button>
            </div>
          </form>
        </Modal>
      )}

      {decisionTarget && (
        <Modal title={`HR Decision · ${decisionTarget.candidateId?.name || ''}`} onClose={() => setDecisionTarget(null)} wide>
          <div className="stack">
            {decisionTarget.feedback?.submittedAt ? (
              <div className="card" style={{ padding: 12, background: 'var(--sunk)' }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>Manager Recommendation: {decisionTarget.feedback.recommendation}</strong>
                  <Pill kind="info">{decisionTarget.feedback.overallRating}/5</Pill>
                </div>
                <div className="sm" style={{ marginTop: 6 }}><b>Strengths:</b> {decisionTarget.feedback.strengths}</div>
                {decisionTarget.feedback.improvements && (
                  <div className="sm"><b>Improvements:</b> {decisionTarget.feedback.improvements}</div>
                )}
                <div className="sm"><b>Comments:</b> {decisionTarget.feedback.comments}</div>
              </div>
            ) : (
              <div className="alert info">
                <span>Manager feedback has not been submitted yet. HR can still record a decision if needed.</span>
              </div>
            )}

            <div className="grid-form">
              <div className="fld">
                <label>Final HR Decision</label>
                <select value={decisionStatus} onChange={(e) => setDecisionStatus(e.target.value as any)}>
                  <option value="Selected">Selected (moves to Offer)</option>
                  <option value="Rejected">Rejected</option>
                  <option value="On Hold">On Hold</option>
                  <option value="Next Round">Next Round</option>
                </select>
              </div>
              <div className="fld">
                <label>HR Remarks {decisionStatus === 'Rejected' ? '*' : ''}</label>
                <input
                  required={decisionStatus === 'Rejected'}
                  placeholder={decisionStatus === 'Rejected' ? 'Required reason for rejection…' : 'Optional remarks…'}
                  value={decisionRemarks}
                  onChange={(e) => setDecisionRemarks(e.target.value)}
                />
              </div>
              <div className="fld full">
                <label className="chk">
                  <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
                  Send email notification to candidate ({decisionTarget.candidateId?.email})
                </label>
              </div>
              {sendEmail && (
                <>
                  <div className="fld full">
                    <label>Email Subject</label>
                    <input value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} />
                  </div>
                  <div className="fld full">
                    <label>Email Body</label>
                    <textarea rows={5} value={emailBody} onChange={(e) => setEmailBody(e.target.value)} />
                  </div>
                </>
              )}
            </div>
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setDecisionTarget(null)}>Close</button>
              <button type="button" className="btn primary" onClick={() => void handleDecision()}>
                Confirm Decision
              </button>
            </div>
          </div>
        </Modal>
      )}

      {viewTarget && (
        <Modal title={`Interview Details · ${viewTarget.candidateId?.name || ''}`} onClose={() => setViewTarget(null)} wide>
          <div className="stack">
            <KV
              rows={[
                ['Candidate', `${viewTarget.candidateId?.name || '—'} (${viewTarget.candidateId?.email || '—'})`],
                ['Position', viewTarget.requisitionId?.title || '—'],
                ['Round & Mode', `${viewTarget.round} · ${viewTarget.mode}`],
                ['Date & Time', `${fdate(viewTarget.date)} at ${viewTarget.startTime} (${viewTarget.durationMins} mins · ${viewTarget.timezone || 'Asia/Kolkata'})`],
                ['Interviewer', `${viewTarget.assignedManagerId?.name || '—'} ${viewTarget.assignedManagerId?.code ? `(${viewTarget.assignedManagerId.code})` : ''}`],
                ['Meeting Link / Location', viewTarget.mode === 'Online' ? (viewTarget.meetingLink || '—') : (viewTarget.location || '—')],
                ['Status', <Pill>{viewTarget.status}</Pill>],
                ['Instructions', viewTarget.instructions || '—'],
                ['Remarks', viewTarget.remarks || '—'],
                ['Email Delivery', `Candidate: ${viewTarget.emailStatus?.candidate || '—'} · Manager: ${viewTarget.emailStatus?.manager || '—'}`],
                ['Manager Feedback', viewTarget.feedback?.submittedAt ? `${viewTarget.feedback.recommendation} (${viewTarget.feedback.overallRating}/5) — ${viewTarget.feedback.comments}` : 'Pending'],
                ['HR Decision', viewTarget.hrDecision?.status ? `${viewTarget.hrDecision.status}${viewTarget.hrDecision.remarks ? ` — ${viewTarget.hrDecision.remarks}` : ''}` : 'Not decided yet'],
              ]}
            />
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setViewTarget(null)}>Close</button>
            </div>
          </div>
        </Modal>
      )}

      {editTarget && editForm && (
        <Modal title={`Edit Interview · ${editTarget.candidateId?.name || ''}`} onClose={() => { setEditTarget(null); setEditForm(null); }} wide>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              await act(
                () => patch(`/talent/interviews/${editTarget._id}`, {
                  ...editForm,
                  durationMins: Number(editForm.durationMins) || 45,
                }),
                'Interview updated',
              );
              setEditTarget(null);
              setEditForm(null);
              await ivQ.refetch();
            }}
          >
            <div className="grid-form">
              <div className="fld">
                <label>Assigned Manager / Interviewer <span className="req">*</span></label>
                <select required value={editForm.assignedManagerId} onChange={(e) => setEditForm({ ...editForm, assignedManagerId: e.target.value })}>
                  <option value="">Select employee…</option>
                  {(emps.items || []).map((e: any) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.code}) — {e.dept}
                    </option>
                  ))}
                </select>
              </div>
              <div className="fld">
                <label>Interview Round</label>
                <select value={editForm.round} onChange={(e) => setEditForm({ ...editForm, round: e.target.value })}>
                  {ROUNDS.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              <div className="fld">
                <label>Status</label>
                <select value={editForm.status} onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
                  <option value="Scheduled">Scheduled</option>
                  <option value="Rescheduled">Rescheduled</option>
                  <option value="Completed">Completed</option>
                  <option value="Cancelled">Cancelled</option>
                  <option value="No Show">No Show</option>
                </select>
              </div>
              <div className="fld">
                <label>Mode</label>
                <select value={editForm.mode} onChange={(e) => setEditForm({ ...editForm, mode: e.target.value })}>
                  {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div className="fld">
                <label>Date <span className="req">*</span></label>
                <input required type="date" value={editForm.date} onChange={(e) => setEditForm({ ...editForm, date: e.target.value })} />
              </div>
              <div className="fld">
                <label>Start Time (IST) <span className="req">*</span></label>
                <input required type="time" value={editForm.startTime} onChange={(e) => setEditForm({ ...editForm, startTime: e.target.value })} />
              </div>
              <div className="fld">
                <label>Duration (minutes)</label>
                <input type="number" min={15} max={240} value={editForm.durationMins} onChange={(e) => setEditForm({ ...editForm, durationMins: Number(e.target.value) })} />
              </div>
              {editForm.mode === 'Online' ? (
                <div className="fld">
                  <label>Meeting Link</label>
                  <input value={editForm.meetingLink} onChange={(e) => setEditForm({ ...editForm, meetingLink: e.target.value })} />
                </div>
              ) : (
                <div className="fld">
                  <label>Location / Phone</label>
                  <input value={editForm.location} onChange={(e) => setEditForm({ ...editForm, location: e.target.value })} />
                </div>
              )}
              <div className="fld full">
                <label>Instructions</label>
                <textarea rows={2} value={editForm.instructions} onChange={(e) => setEditForm({ ...editForm, instructions: e.target.value })} />
              </div>
              <div className="fld full">
                <label>Remarks</label>
                <textarea rows={2} value={editForm.remarks} onChange={(e) => setEditForm({ ...editForm, remarks: e.target.value })} />
              </div>
            </div>
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => { setEditTarget(null); setEditForm(null); }}>Cancel</button>
              <button type="submit" className="btn primary">Save Changes</button>
            </div>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <Confirm
          title="Delete interview?"
          message={`This will permanently remove the ${deleteTarget.round} interview for ${deleteTarget.candidateId?.name || 'this candidate'} scheduled on ${fdate(deleteTarget.date)}.`}
          ok="Delete interview"
          danger
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await act(() => del(`/talent/interviews/${deleteTarget._id}`), 'Interview deleted');
            setDeleteTarget(null);
            await ivQ.refetch();
          }}
        />
      )}
    </div>
  );
}
