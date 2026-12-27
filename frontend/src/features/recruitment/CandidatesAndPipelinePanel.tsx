import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError, uploadFile } from '../../services/api';
import { toQueryString } from '../../services/api/queryString';
import {
  createApplication,
  createCandidate,
  type ApplicationOut,
  type CandidateOut,
  type CandidateSource,
  type RequisitionOut,
} from '../../services/api/talent';

interface CandidatesAndPipelinePanelProps {
  readonly requisitions: readonly RequisitionOut[];
}

export function CandidatesAndPipelinePanel({ requisitions }: CandidatesAndPipelinePanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [sourceFilter, setSourceFilter] = useState<CandidateSource | ''>('');
  const [search, setSearch] = useState('');
  const [candModalOpen, setCandModalOpen] = useState(false);
  const [appModalOpen, setAppModalOpen] = useState(false);

  const candidatesQ = useGet<CandidateOut[]>(
    `/talent/candidates${toQueryString({ source: sourceFilter || undefined, search: search.trim() || undefined })}`,
  );
  const applicationsQ = useGet<ApplicationOut[]>('/talent/applications');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [source, setSource] = useState<CandidateSource>('CAREERS_PAGE');
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [candBusy, setCandBusy] = useState(false);
  const [candError, setCandError] = useState('');

  const [appReqId, setAppReqId] = useState('');
  const [appCandId, setAppCandId] = useState('');
  const [appBusy, setAppBusy] = useState(false);
  const [appError, setAppError] = useState('');

  const candidates = candidatesQ.data ?? [];

  const handleSaveCandidate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (fullName.trim().length < 2) {
      setCandError('Candidate full name is required (min 2 characters).');
      return;
    }
    setCandBusy(true);
    setCandError('');
    try {
      let resumeDocumentId: string | null = null;
      if (resumeFile) {
        resumeDocumentId = await uploadFile(resumeFile, 'resume');
      }
      await createCandidate({
        full_name: fullName.trim(),
        email: email.trim() || null,
        mobile: mobile.trim() || null,
        source,
        resume_document_id: resumeDocumentId,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Candidate registered');
      setCandModalOpen(false);
      setFullName('');
      setEmail('');
      setMobile('');
      setResumeFile(null);
    } catch (ex: unknown) {
      setCandError(ex instanceof ApiError ? ex.message : 'Could not save candidate.');
    } finally {
      setCandBusy(false);
    }
  };

  const handleCreateApplication = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!appReqId || !appCandId) {
      setAppError('Select both a requisition and a candidate.');
      return;
    }
    setAppBusy(true);
    setAppError('');
    try {
      await createApplication({ requisition_id: appReqId, candidate_id: appCandId });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Application linked');
      setAppModalOpen(false);
    } catch (ex: unknown) {
      setAppError(ex instanceof ApiError ? ex.message : 'Could not create application.');
    } finally {
      setAppBusy(false);
    }
  };

  const reqRefOf = (id: string) =>
    requisitions.find((r) => r.requisition_id === id)?.requisition_reference ?? id;
  const candNameOf = (id: string) => candidates.find((c) => c.candidate_id === id)?.full_name ?? id;

  return (
    <div className="stack">
      <Card
        title="Candidate Pool"
        actions={
          <div className="inline">
            <button type="button" className="btn sm" onClick={() => { setAppError(''); setAppModalOpen(true); }}>
              Link application
            </button>
            <button type="button" className="btn sm primary" onClick={() => { setCandError(''); setCandModalOpen(true); }}>
              Add candidate
            </button>
          </div>
        }
      >
        <div className="filters">
          <input
            type="search"
            aria-label="Search candidates"
            placeholder="Search candidate name or email…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Filter source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as CandidateSource | '')}
          >
            <option value="">All sources</option>
            <option value="REFERRAL">REFERRAL</option>
            <option value="JOB_PORTAL">JOB_PORTAL</option>
            <option value="CAREERS_PAGE">CAREERS_PAGE</option>
            <option value="AGENCY">AGENCY</option>
            <option value="CAMPUS">CAMPUS</option>
          </select>
        </div>

        <Async q={candidatesQ}>
          {(rows) => (
            <Table<CandidateOut>
              rows={[...rows]}
              keyOf={(c) => c.candidate_id}
              empty="No candidates registered yet."
              cols={[
                { h: 'Name', f: (c) => <b>{c.full_name}</b> },
                { h: 'Email', f: (c) => c.email ?? '—' },
                { h: 'Source', f: (c) => <Pill>{c.source}</Pill> },
                {
                  h: 'Resume Document',
                  f: (c) => (c.resume_document_id ? <span className="mono sm">{c.resume_document_id}</span> : '—'),
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card title="Active Applications">
        <Async q={applicationsQ}>
          {(apps) => (
            <Table<ApplicationOut>
              rows={[...apps]}
              keyOf={(a) => a.application_id}
              empty="No candidate applications linked yet."
              cols={[
                { h: 'Requisition', f: (a) => <span className="mono">{reqRefOf(a.requisition_id)}</span> },
                { h: 'Candidate', f: (a) => <b>{candNameOf(a.candidate_id)}</b> },
                { h: 'Stage', f: (a) => <Pill>{a.application_stage}</Pill> },
              ]}
            />
          )}
        </Async>
      </Card>

      {candModalOpen && (
        <Modal title="Register Candidate" onClose={() => setCandModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleSaveCandidate(e)}>
            <div className="fld full">
              <label htmlFor="cand-name">Full name <span className="req">*</span></label>
              <input id="cand-name" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="cand-email">Email</label>
              <input id="cand-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="cand-mobile">Mobile</label>
              <input id="cand-mobile" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="cand-source">Source</label>
              <select id="cand-source" value={source} onChange={(e) => setSource(e.target.value as CandidateSource)}>
                <option value="CAREERS_PAGE">CAREERS_PAGE</option>
                <option value="REFERRAL">REFERRAL</option>
                <option value="JOB_PORTAL">JOB_PORTAL</option>
                <option value="AGENCY">AGENCY</option>
                <option value="CAMPUS">CAMPUS</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="cand-resume">Resume file</label>
              <input
                id="cand-resume"
                type="file"
                accept=".pdf,.doc,.docx"
                onChange={(e) => setResumeFile(e.target.files?.[0] ?? null)}
              />
            </div>
            {candError && <div className="form-err full" role="alert">{candError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setCandModalOpen(false)} disabled={candBusy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={candBusy}>
                {candBusy ? 'Saving…' : 'Save candidate'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {appModalOpen && (
        <Modal title="Link Candidate to Requisition" onClose={() => setAppModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleCreateApplication(e)}>
            <div className="fld full">
              <label htmlFor="app-req">Requisition <span className="req">*</span></label>
              <select id="app-req" value={appReqId} onChange={(e) => setAppReqId(e.target.value)} required>
                <option value="">Select requisition…</option>
                {requisitions.map((r) => (
                  <option key={r.requisition_id} value={r.requisition_id}>
                    {r.requisition_reference} ({r.requisition_status})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="app-cand">Candidate <span className="req">*</span></label>
              <select id="app-cand" value={appCandId} onChange={(e) => setAppCandId(e.target.value)} required>
                <option value="">Select candidate…</option>
                {candidates.map((c) => (
                  <option key={c.candidate_id} value={c.candidate_id}>
                    {c.full_name}
                  </option>
                ))}
              </select>
            </div>
            {appError && <div className="form-err full" role="alert">{appError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setAppModalOpen(false)} disabled={appBusy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={appBusy}>
                {appBusy ? 'Linking…' : 'Create application'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
