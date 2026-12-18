import { useEffect, useState } from 'react';
import { Async, Card, Pill } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { useMe } from '../../hooks/auth';
import { put } from '../../services/api';

const PRESET_DAYS = [30, 60, 90, 180] as const;

const DEFAULT_MESSAGE =
  'Thank you for your interest in {company}. A candidate cooling-off period applies until {eligibleDate}. You are welcome to apply again after that date.';

export function CoolingSettingsPanel() {
  const me = useMe();
  const q = useGet<any>('/talent/cooling-settings');
  const act = useAction();

  const canEdit =
    me?.user?.role === 'hr' &&
    (me.user.isSuperAdmin || !me.user.modulePermissions || Boolean(me.user.modulePermissions.recruitment?.edit));

  const [enabled, setEnabled] = useState(true);
  const [durationDays, setDurationDays] = useState<number>(90);
  const [scope, setScope] = useState<'all_jobs' | 'same_position'>('all_jobs');
  const [startTrigger, setStartTrigger] = useState<'rejection_date' | 'last_interview_date'>('rejection_date');
  const [notificationMessage, setNotificationMessage] = useState(DEFAULT_MESSAGE);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setEnabled(Boolean(q.data.enabled));
    setDurationDays(Number(q.data.durationDays) || 90);
    setScope(q.data.scope === 'same_position' ? 'same_position' : 'all_jobs');
    setStartTrigger(q.data.startTrigger === 'last_interview_date' ? 'last_interview_date' : 'rejection_date');
    setNotificationMessage(q.data.notificationMessage || DEFAULT_MESSAGE);
  }, [q.data]);

  const sampleDate = (() => {
    const d = new Date();
    d.setDate(d.getDate() + (Number(durationDays) || 90));
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  })();

  const previewText = (notificationMessage || DEFAULT_MESSAGE)
    .replace(/\{candidateName\}/gi, 'Aarav Sharma')
    .replace(/\{company\}/gi, q.data?.company || 'DNAsset')
    .replace(/\{eligibleDate\}/gi, sampleDate)
    .replace(/\{remainingDays\}/gi, String(durationDays || 90))
    .replace(/\{jobTitle\}/gi, 'Senior Engineer');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      await act(
        () =>
          put('/talent/cooling-settings', {
            enabled,
            durationDays: Math.max(1, Math.min(730, Math.round(Number(durationDays) || 90))),
            scope,
            startTrigger,
            notificationMessage: notificationMessage.trim() || DEFAULT_MESSAGE,
          }),
        'Candidate cooling period settings updated',
      );
      q.refetch();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title="Candidate Cooling Period"
      actions={<Pill kind={enabled ? 'good' : 'muted'}>{enabled ? 'Enabled' : 'Disabled'}</Pill>}
    >
      <p className="sm muted" style={{ marginTop: 0, marginBottom: 14 }}>
        Recruitment → Settings · Configure automatic reapplication restrictions after rejection.
      </p>
      <Async q={q}>
        {() => (
          <form className="stack" style={{ gap: 18 }} onSubmit={handleSave}>
            {!canEdit && (
              <div className="alert info">
                You have read-only access. Contact a Super Admin or an HR Admin with recruitment edit permission to modify cooling-period policies.
              </div>
            )}

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                padding: '12px 14px',
                borderRadius: 8,
                border: '1px solid var(--line)',
                background: 'var(--sunk)',
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>Enable candidate cooling period</div>
                <div className="sm muted">
                  Automatically enforce a waiting window before rejected candidates can reapply or be re-entered into the pipeline.
                </div>
              </div>
              <label className="chk" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={!canEdit}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                <span>{enabled ? 'Active' : 'Disabled'}</span>
              </label>
            </div>

            <div className="grid-form">
              <div className="fld full">
                <label htmlFor="cooling-days">Cooling period duration (days) *</label>
                <div className="inline" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  {PRESET_DAYS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      disabled={!canEdit}
                      className={`btn sm ${Number(durationDays) === d ? 'primary' : 'ghost'}`}
                      onClick={() => setDurationDays(d)}
                    >
                      {d} days
                    </button>
                  ))}
                </div>
                <input
                  id="cooling-days"
                  type="number"
                  min={1}
                  max={730}
                  required
                  disabled={!canEdit}
                  value={durationDays}
                  onChange={(e) => setDurationDays(Number(e.target.value))}
                  style={{ maxWidth: 220 }}
                />
                <span className="sm muted">Choose a preset (30, 60, 90, 180 days) or enter a custom duration (1–730 days).</span>
              </div>

              <div className="fld">
                <label htmlFor="cooling-scope">Restriction scope *</label>
                <select
                  id="cooling-scope"
                  disabled={!canEdit}
                  value={scope}
                  onChange={(e) => setScope(e.target.value as any)}
                >
                  <option value="all_jobs">Across all job openings</option>
                  <option value="same_position">Only the same job position</option>
                </select>
                <span className="sm muted">
                  {scope === 'all_jobs'
                    ? 'Blocks new applications to any open requisition while active.'
                    : 'Allows applying to other roles; restricts reapplying to the same requisition or role title.'}
                </span>
              </div>

              <div className="fld">
                <label htmlFor="cooling-start">Cooling period starts from *</label>
                <select
                  id="cooling-start"
                  disabled={!canEdit}
                  value={startTrigger}
                  onChange={(e) => setStartTrigger(e.target.value as any)}
                >
                  <option value="rejection_date">Rejection date (default)</option>
                  <option value="last_interview_date">Last completed interview date</option>
                </select>
                <span className="sm muted">
                  Falls back to rejection date if no completed interview is on record.
                </span>
              </div>

              <div className="fld full">
                <label htmlFor="cooling-msg">Candidate notification message *</label>
                <textarea
                  id="cooling-msg"
                  rows={3}
                  maxLength={1000}
                  required
                  disabled={!canEdit}
                  value={notificationMessage}
                  onChange={(e) => setNotificationMessage(e.target.value)}
                />
                <span className="sm muted">
                  Supported placeholders: <code>{'{candidateName}'}</code>, <code>{'{company}'}</code>,{' '}
                  <code>{'{eligibleDate}'}</code>, <code>{'{remainingDays}'}</code>, <code>{'{jobTitle}'}</code>
                </span>
              </div>
            </div>

            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                border: '1px solid var(--line)',
                background: 'var(--panel)',
              }}
            >
              <div className="sm muted" style={{ marginBottom: 4 }}>Candidate notification preview</div>
              <div style={{ fontSize: '0.9rem' }}>{previewText}</div>
            </div>

            {canEdit && (
              <div className="inline" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? 'Saving…' : 'Save cooling policy'}
                </button>
              </div>
            )}
          </form>
        )}
      </Async>
    </Card>
  );
}
