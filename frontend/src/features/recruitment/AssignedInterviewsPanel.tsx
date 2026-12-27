import { useMemo, useState } from 'react';
import { Async, Card, Empty, KV, Modal, Pill, Table } from '../../components/ui';
import { useGet } from '../../hooks/data';
import type { ApplicationOut, CandidateOut, InterviewOut } from '../../services/api/talent';
import { fdt } from '../../services/format';

interface EnrichedInterview {
  readonly interview: InterviewOut;
  readonly candidateName: string;
  readonly applicationStage: string;
}

export function AssignedInterviewsPanel({ hideWhenEmpty = false }: { readonly hideWhenEmpty?: boolean }) {
  const interviewsQ = useGet<InterviewOut[]>('/talent/interviews');
  const applicationsQ = useGet<ApplicationOut[]>('/talent/applications');
  const candidatesQ = useGet<CandidateOut[]>('/talent/candidates');
  const [selected, setSelected] = useState<EnrichedInterview | null>(null);

  const items = useMemo<EnrichedInterview[]>(() => {
    const interviews = interviewsQ.data ?? [];
    const applications = applicationsQ.data ?? [];
    const candidates = candidatesQ.data ?? [];

    return interviews.map((iv) => {
      const app = applications.find((a) => a.application_id === iv.application_id);
      const cand = app ? candidates.find((c) => c.candidate_id === app.candidate_id) : undefined;
      return {
        interview: iv,
        candidateName: cand?.full_name ?? iv.application_id,
        applicationStage: app?.application_stage ?? 'INTERVIEW',
      };
    });
  }, [applicationsQ.data, candidatesQ.data, interviewsQ.data]);

  if (hideWhenEmpty && (interviewsQ.isLoading || interviewsQ.isError || items.length === 0)) {
    return null;
  }

  return (
    <>
      <Async q={interviewsQ}>
        {() => (
          <Card title={`Assigned Interviews (${items.length})`}>
            {items.length === 0 ? (
              <Empty>No interviews scheduled right now.</Empty>
            ) : (
              <Table<EnrichedInterview>
                rows={items}
                keyOf={(row) => row.interview.interview_id}
                cols={[
                  {
                    h: 'Candidate',
                    f: (row) => (
                      <div>
                        <b>{row.candidateName}</b>
                        <div className="sm muted">Stage: {row.applicationStage}</div>
                      </div>
                    ),
                  },
                  {
                    h: 'Round & Schedule',
                    f: (row) => (
                      <div>
                        Round {row.interview.round_no}
                        <div className="sm muted">{fdt(row.interview.scheduled_at)}</div>
                      </div>
                    ),
                  },
                  {
                    h: 'Evaluation',
                    f: (row) =>
                      row.interview.recommendation ? (
                        <Pill kind={row.interview.recommendation === 'HIRE' ? 'good' : 'warn'}>
                          {row.interview.recommendation}
                          {row.interview.rating !== null ? ` (${row.interview.rating}/5)` : ''}
                        </Pill>
                      ) : (
                        <Pill kind="info">Scheduled</Pill>
                      ),
                  },
                  {
                    h: 'Feedback',
                    f: (row) => row.interview.feedback ?? '—',
                  },
                  {
                    h: 'Details',
                    f: (row) => (
                      <button type="button" className="btn sm" onClick={() => setSelected(row)}>
                        View
                      </button>
                    ),
                  },
                ]}
              />
            )}
          </Card>
        )}
      </Async>

      {selected && (
        <Modal title={`Interview · ${selected.candidateName}`} onClose={() => setSelected(null)}>
          <KV
            rows={[
              ['Candidate', selected.candidateName],
              ['Stage', selected.applicationStage],
              ['Round', String(selected.interview.round_no)],
              ['Scheduled at', fdt(selected.interview.scheduled_at)],
              ['Rating', selected.interview.rating !== null ? `${selected.interview.rating}/5` : '—'],
              ['Recommendation', selected.interview.recommendation ?? 'Pending'],
              ['Feedback', selected.interview.feedback ?? '—'],
            ]}
          />
          <div className="dlg-actions">
            <button type="button" className="btn primary" onClick={() => setSelected(null)}>
              Close
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
