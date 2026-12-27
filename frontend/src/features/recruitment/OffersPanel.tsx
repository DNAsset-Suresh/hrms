import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError, uploadFile } from '../../services/api';
import type { DesignationOut } from '../../services/api/org';
import {
  acceptOffer,
  createOffer,
  type ApplicationOut,
  type CandidateOut,
  type OfferAcceptOut,
  type OfferOut,
  type TalentEmploymentType,
} from '../../services/api/talent';
import { fdate } from '../../services/format';

interface OffersPanelProps {
  readonly applications: readonly ApplicationOut[];
  readonly candidates: readonly CandidateOut[];
  readonly designations: readonly DesignationOut[];
}

export function OffersPanel({ applications, candidates, designations }: OffersPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const offersQ = useGet<OfferOut[]>('/talent/offers');

  const [createOpen, setCreateOpen] = useState(false);
  const [acceptTarget, setAcceptTarget] = useState<OfferOut | null>(null);
  const [acceptedResult, setAcceptedResult] = useState<OfferAcceptOut | null>(null);

  const [applicationId, setApplicationId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [annualCtc, setAnnualCtc] = useState('900000');
  const [joiningDate, setJoiningDate] = useState('2027-01-15');
  const [offerDocFile, setOfferDocFile] = useState<File | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  const [employeeNumber, setEmployeeNumber] = useState('');
  const [employmentType, setEmploymentType] = useState<TalentEmploymentType>('PERMANENT');
  const [probationMonths, setProbationMonths] = useState('6');
  const [acceptBusy, setAcceptBusy] = useState(false);
  const [acceptError, setAcceptError] = useState('');

  const candidateLabelOfApp = (appId: string) => {
    const app = applications.find((a) => a.application_id === appId);
    const cand = app ? candidates.find((c) => c.candidate_id === app.candidate_id) : undefined;
    return cand?.full_name ?? appId;
  };
  const desigTitleOf = (id: string) => designations.find((d) => d.designation_id === id)?.title ?? id;

  const handleCreateOffer = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const ctc = Number(annualCtc);
    if (!applicationId || !designationId || !Number.isFinite(ctc) || ctc <= 0) {
      setCreateError('Application, designation, and positive annual CTC are required.');
      return;
    }
    setCreateBusy(true);
    setCreateError('');
    try {
      let offerDocId: string | null = null;
      if (offerDocFile) {
        offerDocId = await uploadFile(offerDocFile, 'document');
      }
      await createOffer({
        application_id: applicationId,
        designation_id: designationId,
        annual_ctc: ctc,
        currency_code: 'INR',
        proposed_joining_date: joiningDate,
        offer_document_id: offerDocId,
      });
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Offer issued');
      setCreateOpen(false);
      setOfferDocFile(null);
    } catch (ex: unknown) {
      setCreateError(ex instanceof ApiError ? ex.message : 'Could not create offer.');
    } finally {
      setCreateBusy(false);
    }
  };

  const handleAcceptOffer = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!acceptTarget || employeeNumber.trim().length < 2) {
      setAcceptError('Employee number must be at least 2 characters.');
      return;
    }
    setAcceptBusy(true);
    setAcceptError('');
    try {
      const res = await acceptOffer(acceptTarget.offer_id, {
        employee_number: employeeNumber.trim(),
        employment_type: employmentType,
        probation_months: Number(probationMonths) || 6,
      });
      setAcceptedResult(res);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Offer accepted & pre-joining created');
      setAcceptTarget(null);
      setEmployeeNumber('');
    } catch (ex: unknown) {
      setAcceptError(ex instanceof ApiError ? ex.message : 'Could not accept offer.');
    } finally {
      setAcceptBusy(false);
    }
  };

  return (
    <Card
      title="Offers & Pre-Joining Handoff"
      actions={
        <button type="button" className="btn sm primary" onClick={() => { setCreateError(''); setCreateOpen(true); }}>
          Create offer
        </button>
      }
    >
      {acceptedResult && (
        <div className="alert good" role="status">
          <b>Pre-joining employee & onboarding checklist provisioned</b>
          <span>
            Employee ID: <span className="mono">{acceptedResult.employee_id}</span> · Checklist:{' '}
            <span className="mono">{acceptedResult.checklist_id || '—'}</span>
          </span>
          <Link className="btn sm" to={`/onboarding/${acceptedResult.employee_id}`}>
            Open Onboarding Checklist
          </Link>
        </div>
      )}

      <Async q={offersQ}>
        {(rows) => (
          <Table<OfferOut>
            rows={[...rows]}
            keyOf={(o) => o.offer_id}
            empty="No offers issued yet."
            cols={[
              { h: 'Candidate', f: (o) => <b>{candidateLabelOfApp(o.application_id)}</b> },
              { h: 'Designation', f: (o) => desigTitleOf(o.designation_id) },
              { h: 'CTC', f: (o) => (o.annual_ctc ? `${o.currency_code} ${o.annual_ctc}` : '—'), num: true },
              { h: 'Joining Date', f: (o) => fdate(o.proposed_joining_date) },
              { h: 'Status', f: (o) => <Pill>{o.offer_status}</Pill> },
              {
                h: 'Actions',
                f: (o) =>
                  o.offer_status !== 'ACCEPTED' ? (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setAcceptError('');
                        setAcceptTarget(o);
                      }}
                    >
                      Accept offer
                    </button>
                  ) : (
                    <span className="sm muted">Hired</span>
                  ),
              },
            ]}
          />
        )}
      </Async>

      {createOpen && (
        <Modal title="Issue Offer" onClose={() => setCreateOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleCreateOffer(e)}>
            <div className="fld full">
              <label htmlFor="off-app">Application <span className="req">*</span></label>
              <select id="off-app" value={applicationId} onChange={(e) => setApplicationId(e.target.value)} required>
                <option value="">Select application…</option>
                {applications.map((a) => (
                  <option key={a.application_id} value={a.application_id}>
                    {candidateLabelOfApp(a.application_id)} ({a.application_stage})
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="off-desig">Designation <span className="req">*</span></label>
              <select id="off-desig" value={designationId} onChange={(e) => setDesignationId(e.target.value)} required>
                <option value="">Select designation…</option>
                {designations.map((d) => (
                  <option key={d.designation_id} value={d.designation_id}>{d.title}</option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="off-ctc">Annual CTC <span className="req">*</span></label>
              <input id="off-ctc" type="number" min={1} value={annualCtc} onChange={(e) => setAnnualCtc(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="off-doj">Proposed joining date</label>
              <input id="off-doj" type="date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="off-doc">Offer document PDF</label>
              <input id="off-doc" type="file" accept=".pdf" onChange={(e) => setOfferDocFile(e.target.files?.[0] ?? null)} />
            </div>
            {createError && <div className="form-err full" role="alert">{createError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setCreateOpen(false)} disabled={createBusy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={createBusy}>
                {createBusy ? 'Saving…' : 'Save offer'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {acceptTarget && (
        <Modal title="Accept Offer & Create Pre-Joining Employee" onClose={() => setAcceptTarget(null)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleAcceptOffer(e)}>
            <div className="fld full">
              <label htmlFor="acc-empno">Employee number <span className="req">*</span></label>
              <input id="acc-empno" value={employeeNumber} onChange={(e) => setEmployeeNumber(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="acc-etype">Employment type</label>
              <select
                id="acc-etype"
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value as TalentEmploymentType)}
              >
                <option value="PERMANENT">PERMANENT</option>
                <option value="CONTRACT">CONTRACT</option>
                <option value="INTERN">INTERN</option>
                <option value="CONSULTANT">CONSULTANT</option>
                <option value="FRANCHISE_STAFF">FRANCHISE_STAFF</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="acc-prob">Probation months</label>
              <input
                id="acc-prob"
                type="number"
                min={0}
                max={36}
                value={probationMonths}
                onChange={(e) => setProbationMonths(e.target.value)}
              />
            </div>
            {acceptError && <div className="form-err full" role="alert">{acceptError}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setAcceptTarget(null)} disabled={acceptBusy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={acceptBusy}>
                {acceptBusy ? 'Provisioning…' : 'Confirm acceptance'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
