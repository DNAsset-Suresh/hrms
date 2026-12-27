import { useState, type FormEvent } from 'react';
import { Async, Card, PageHead, Pill, Table } from '../components/ui';
import { useGet } from '../hooks/data';
import { useI18n } from '../hooks/i18n';
import { ApiError } from '../services/api';
import {
  sendAiChat,
  type AiChatResponse,
  type AiInteractionOut,
} from '../services/api/insights';

function formatSourceLabel(src: string | Readonly<Record<string, unknown>>): string {
  if (typeof src === 'string') return src;
  return String(src['title'] ?? src['label'] ?? src['source'] ?? JSON.stringify(src));
}

export function AiAssistant() {
  const { t } = useI18n();
  const historyQ = useGet<AiInteractionOut[]>('/ai/interactions?limit=25');
  const [prompt, setPrompt] = useState('');
  const [purpose, setPurpose] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [response, setResponse] = useState<AiChatResponse | null>(null);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setErrorMsg('');
    setBusy(true);
    try {
      const res = await sendAiChat({
        prompt: prompt.trim(),
        purpose: purpose.trim() || undefined,
      });
      setResponse(res);
      await historyQ.refetch();
    } catch (err: unknown) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Assistant request failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title={t('ai.title')} desc={t('ai.desc')} />

      <Card title="Ask HRMS AI Assistant (HR-SCR-15)">
        <form onSubmit={(e) => void onSubmit(e)}>
          <div className="fld">
            <label htmlFor="ai-prompt">Prompt (1–2,000 characters)</label>
            <textarea
              id="ai-prompt"
              maxLength={2000}
              required
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g., Show attendance exceptions in my branch, or List KPI definitions"
            />
          </div>
          <div className="fld" style={{ marginTop: 8 }}>
            <label htmlFor="ai-purpose">Business purpose (only needed if querying restricted payroll/medical scope)</label>
            <input
              id="ai-purpose"
              maxLength={500}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="Optional stated purpose"
            />
          </div>
          <div style={{ marginTop: 12 }}>
            <button type="submit" className="btn primary" disabled={busy || !prompt.trim()}>
              {busy ? 'Evaluating…' : 'Send to Assistant'}
            </button>
          </div>
        </form>

        {errorMsg && (
          <div className="alert bad" role="alert" style={{ marginTop: 12 }}>
            {errorMsg}
          </div>
        )}

        {response && (
          <div className={`alert ${response.allowed ? 'good' : 'warn'}`} role="status" style={{ marginTop: 12 }}>
            <div>
              <Pill kind={response.allowed ? 'good' : 'bad'}>{response.decision}</Pill>{' '}
              <b>{response.reason_code}</b> ({response.resolved_action ?? 'unmapped'})
            </div>
            <p style={{ marginTop: 6 }}>{response.summary}</p>
            {response.guidance && (
              <p className="sm">
                <b>Guidance:</b> {response.guidance}
              </p>
            )}
            {response.sources.length > 0 && (
              <p className="sm muted">Sources: {response.sources.map(formatSourceLabel).join(', ')}</p>
            )}
            {response.allowed && Object.keys(response.data).length > 0 && (
              <pre style={{ marginTop: 8, overflowX: 'auto' }}>{JSON.stringify(response.data, null, 2)}</pre>
            )}
          </div>
        )}
      </Card>

      <Card title="Redacted Interaction Audit Log (hr_ai_interactions)">
        <Async q={historyQ}>
          {(rows) => (
            <Table<AiInteractionOut>
              rows={rows}
              keyOf={(r) => r.interaction_id}
              empty="No AI interactions recorded yet."
              cols={[
                { h: 'Decision', f: (r) => <Pill kind={r.decision === 'ALLOW' ? 'good' : 'bad'}>{r.decision}</Pill> },
                { h: 'Reason Class', k: 'reason_code' },
                { h: 'Resolved Action', f: (r) => r.resolved_action ?? '—' },
                { h: 'Redacted Prompt', k: 'prompt_redacted' },
                { h: 'Summary', f: (r) => r.response_summary ?? '—' },
              ]}
            />
          )}
        </Async>
      </Card>
    </>
  );
}
