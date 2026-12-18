import { useState, useMemo } from 'react';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useMe } from '../hooks/auth';
import { useEmployeeOptions, useSettings, useStorage } from '../hooks/options';
import { Async, Card, Confirm, FormModal, Modal, PageHead, Pill, Table, Tabs, Empty } from '../components/ui';
import { download, get, openFile, patch, post, postFormData, saveBlob, uploadFile } from '../services/api';
import { fdate, fdt, inr, todayIST } from '../services/format';
import { ApiError } from '../services/api';
import { SetupLinkNotice } from '../features/accounts/SetupLinkNotice';
import { ResumeUploadTab } from '../features/recruitment/ResumeUploadTab';
import { InterviewsTab } from '../features/recruitment/InterviewsTab';
import { CoolingSettingsPanel } from '../features/recruitment/CoolingSettingsPanel';

async function openCandidateResume(c: { resumeFileId?: string; resumeDraftId?: string }) {
  if (c.resumeFileId) {
    await openFile(c.resumeFileId);
    return;
  }
  if (!c.resumeDraftId) return;
  const data = await get<{ filename: string; contentType: string; dataBase64: string }>(
    `/talent/resumes/drafts/${c.resumeDraftId}/file`
  );
  const bin = atob(data.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: data.contentType || 'application/octet-stream' });
  if (data.contentType === 'application/pdf') {
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } else {
    saveBlob(blob, data.filename || 'resume.docx');
  }
}

const STAGES = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'] as const;

const MOVES: Record<string, string[]> = {
  Applied: ['Screening', 'Rejected'],
  Screening: ['Interview', 'Rejected', 'Applied'],
  Interview: ['Offer', 'Rejected', 'Screening'],
  Offer: ['Rejected', 'Interview'],
  Rejected: ['Applied'],
  Hired: [],
};

const NEXT_STAGE: Record<string, string> = {
  Applied: 'Screening',
  Screening: 'Interview',
  Interview: 'Offer',
};

const SOURCES = ['Referral', 'LinkedIn', 'Careers page', 'Agency', 'Campus', 'Other'];

// ---------------- Requisitions Component ----------------
function Requisitions({ onSelectReq }: { onSelectReq?: (reqId: string) => void }) {
  const q = useGet<any>('/talent/requisitions');
  const settings = useSettings();
  const emps = useEmployeeOptions();
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const items = useMemo(() => {
    let list = q.data?.items || [];
    if (search.trim()) {
      const term = search.toLowerCase();
      list = list.filter((r: any) =>
        r.code?.toLowerCase().includes(term) ||
        r.title?.toLowerCase().includes(term) ||
        r.dept?.toLowerCase().includes(term) ||
        r.location?.toLowerCase().includes(term)
      );
    }
    if (statusFilter) {
      list = list.filter((r: any) => r.status === statusFilter);
    }
    return list;
  }, [q.data?.items, search, statusFilter]);

  return (
    <Card
      title="Job requisitions"
      actions={
        <button className="btn sm primary" onClick={() => open({ kind: 'new' })}>
          + Open requisition
        </button>
      }
    >
      <div className="filters" style={{ marginBottom: 16 }}>
        <input
          type="search"
          placeholder="Search by role, code, department, location…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search requisitions"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by requisition status"
        >
          <option value="">All statuses</option>
          <option value="Open">Open</option>
          <option value="On hold">On hold</option>
          <option value="Filled">Filled</option>
          <option value="Closed">Closed</option>
        </select>
        {(search || statusFilter) && (
          <button
            className="btn sm ghost"
            onClick={() => {
              setSearch('');
              setStatusFilter('');
            }}
          >
            Clear filters
          </button>
        )}
        <span className="sm muted" style={{ marginLeft: 'auto' }}>
          {items.length} requisition{items.length === 1 ? '' : 's'}
        </span>
      </div>

      <Async q={q}>
        {() => (
          <Table
            rows={items}
            empty={
              search || statusFilter
                ? 'No requisitions match the selected filters.'
                : 'No requisitions opened yet. Click "+ Open requisition" to begin recruiting.'
            }
            cols={[
              { h: 'Code', f: (r: any) => <code>{r.code}</code> },
              {
                h: 'Role & Details',
                f: (r: any) => (
                  <>
                    <b>{r.title}</b>
                    <div className="sm muted">
                      {r.dept} {r.location ? `· ${r.location}` : ''}
                    </div>
                  </>
                ),
              },
              {
                h: 'Progress',
                f: (r: any) => (
                  <div>
                    <span style={{ fontWeight: 600 }}>{r.filled}</span> of {r.openings} filled
                    <div
                      style={{
                        height: 6,
                        background: 'var(--line-2, #333)',
                        borderRadius: 3,
                        overflow: 'hidden',
                        marginTop: 4,
                        width: 100,
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.min(100, (r.filled / (r.openings || 1)) * 100)}%`,
                          background: r.filled >= r.openings ? 'var(--good, #10b981)' : 'var(--accent, #f59e0b)',
                        }}
                      />
                    </div>
                  </div>
                ),
              },
              {
                h: 'Pipeline distribution',
                f: (r: any) => {
                  const stagesWithCounts = STAGES.filter((s) => r.pipeline?.[s]);
                  if (!stagesWithCounts.length) return <span className="muted">—</span>;
                  return (
                    <div className="inline" style={{ gap: 4, flexWrap: 'wrap' }}>
                      {stagesWithCounts.map((s) => (
                        <span key={s} className="pill info sm" style={{ fontSize: '0.72rem', padding: '2px 6px' }}>
                          {s}: {r.pipeline[s]}
                        </span>
                      ))}
                    </div>
                  );
                },
              },
              { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
              {
                h: 'Actions',
                f: (r: any) => (
                  <div className="inline" style={{ gap: 6 }}>
                    {onSelectReq && (
                      <button
                        className="btn sm"
                        title="View candidate pipeline for this requisition"
                        onClick={() => onSelectReq(r._id)}
                      >
                        Pipeline
                      </button>
                    )}
                    {r.status !== 'Filled' && (
                      <button className="btn sm ghost" onClick={() => open({ kind: 'edit', r })}>
                        Edit
                      </button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        )}
      </Async>

      {dlg?.kind === 'new' && (
        <FormModal
          title="Open job requisition"
          onClose={close}
          initial={{ dept: settings.data?.departments?.[0] || 'Engineering', openings: 1 }}
          fields={[
            { n: 'title', l: 'Job title', req: true, ph: 'e.g. Senior Frontend Engineer' },
            { n: 'dept', l: 'Department', t: 'select', o: settings.data?.departments || ['Engineering', 'Product', 'HR', 'Finance', 'Sales'] },
            { n: 'location', l: 'Location', ph: 'e.g. Chennai / Remote' },
            { n: 'openings', l: 'Openings to fill', t: 'number', min: 1, req: true },
            { n: 'hiringManagerId', l: 'Hiring manager', t: 'select', o: emps.opts('None selected') },
          ]}
          onSubmit={(v) =>
            act(
              () =>
                post('/talent/requisitions', {
                  ...v,
                  openings: Number(v.openings),
                  hiringManagerId: v.hiringManagerId || undefined,
                }),
              'Job requisition opened successfully'
            )
          }
        />
      )}

      {dlg?.kind === 'edit' && (
        <FormModal
          title={`Edit Requisition: ${dlg.r.code}`}
          onClose={close}
          initial={{
            title: dlg.r.title,
            location: dlg.r.location,
            openings: dlg.r.openings,
            status: dlg.r.status,
          }}
          fields={[
            { n: 'title', l: 'Job title', req: true },
            { n: 'location', l: 'Location' },
            { n: 'openings', l: 'Openings', t: 'number', min: dlg.r.filled || 1, req: true },
            { n: 'status', l: 'Status', t: 'select', o: ['Open', 'On hold', 'Closed'] },
          ]}
          onSubmit={(v) =>
            act(
              () =>
                patch(`/talent/requisitions/${dlg.r._id}`, {
                  ...v,
                  openings: Number(v.openings),
                }),
              'Requisition updated'
            )
          }
        />
      )}
    </Card>
  );
}

// ---------------- Pipeline Component ----------------
function Pipeline({
  initialReqId = '',
  onGoToReqs,
}: {
  initialReqId?: string;
  onGoToReqs?: () => void;
}) {
  const me = useMe();
  const reqs = useGet<any>('/talent/requisitions');
  const offersQuery = useGet<any>('/talent/offers');
  const coolingPolicyQ = useGet<any>('/talent/cooling-settings');
  const [rid, setRid] = useState(initialReqId);
  const q = useGet<any>(`/talent/candidates${rid ? `?requisitionId=${rid}` : ''}`);
  const settings = useSettings();
  const emps = useEmployeeOptions();
  const storage = useStorage();
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [hired, setHired] = useState<any>(null);
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);

  const canRemoveCooling =
    me?.user?.role === 'hr' &&
    (me.user.isSuperAdmin || !me.user.modulePermissions || Boolean(me.user.modulePermissions.recruitment?.approve));

  // Search & Filter state
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [ratingFilter, setRatingFilter] = useState('');
  const [coolingFilter, setCoolingFilter] = useState('');

  const openReqs = (reqs.data?.items || []).filter((r: any) => r.status === 'Open');
  const allCandidates: any[] = q.data?.items || [];
  const allOffers: any[] = offersQuery.data?.items || [];

  // Map each candidate to their latest offer (if any)
  const candidateOfferMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const o of allOffers) {
      const cId = o.candidateId?._id || o.candidateId;
      if (cId && !map.has(cId)) {
        map.set(cId, o);
      }
    }
    return map;
  }, [allOffers]);

  // Filtered candidate list
  const filteredCandidates = useMemo(() => {
    let list = allCandidates;
    if (search.trim()) {
      const term = search.toLowerCase();
      list = list.filter((c: any) =>
        c.name?.toLowerCase().includes(term) ||
        c.email?.toLowerCase().includes(term) ||
        c.phone?.includes(term) ||
        c.notes?.toLowerCase().includes(term) ||
        c.source?.toLowerCase().includes(term) ||
        c.requisitionId?.title?.toLowerCase().includes(term) ||
        c.requisitionId?.code?.toLowerCase().includes(term)
      );
    }
    if (stageFilter) {
      list = list.filter((c: any) => c.stage === stageFilter);
    }
    if (sourceFilter) {
      list = list.filter((c: any) => c.source === sourceFilter);
    }
    if (ratingFilter) {
      const minR = Number(ratingFilter);
      list = list.filter((c: any) => (c.rating || 0) >= minR);
    }
    if (coolingFilter === 'active') {
      list = list.filter((c: any) => c.coolingStatus === 'active' || (c.coolingPeriodUntil && new Date(c.coolingPeriodUntil) > new Date()));
    } else if (coolingFilter === 'eligible_again') {
      list = list.filter((c: any) => c.coolingStatus === 'expired' || c.coolingStatus === 'removed');
    }
    return list;
  }, [allCandidates, search, stageFilter, sourceFilter, ratingFilter, coolingFilter]);

  const hasActiveFilters = Boolean(search || rid || stageFilter || sourceFilter || ratingFilter || coolingFilter);

  const clearAllFilters = () => {
    setSearch('');
    setRid('');
    setStageFilter('');
    setSourceFilter('');
    setRatingFilter('');
    setCoolingFilter('');
  };

  // Stage change handler with loading protection
  const handleStageMove = async (candidateId: string, candidateName: string, newStage: string) => {
    if (!newStage || busyCandidateId) return;
    if (newStage === 'Rejected') {
      const candidate = allCandidates.find((c) => c._id === candidateId);
      open({ kind: 'reject', c: candidate });
      return;
    }
    setBusyCandidateId(candidateId);
    try {
      await act(
        () => post(`/talent/candidates/${candidateId}/stage`, { stage: newStage }),
        `${candidateName} moved to ${newStage}`
      );
    } catch (e: any) {
      if (e instanceof ApiError && e.details?.cooling) {
        open({ kind: 'coolingBlocked', cooling: e.details.cooling, candidateName });
      }
    } finally {
      setBusyCandidateId(null);
    }
  };

  return (
    <>
      {hired && (
        <div style={{ marginBottom: 16 }}>
          <SetupLinkNotice url={hired.setupUrl} note={`${hired.code} created successfully. ${hired.delivery}`} />
        </div>
      )}

      {/* Requisition guidance banner if 0 open requisitions exist */}
      {!reqs.isLoading && openReqs.length === 0 && (
        <div className="alert warn" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <b>No open job requisitions.</b> Candidates must belong to an active open requisition.
          </div>
          {onGoToReqs && (
            <button className="btn sm primary" onClick={onGoToReqs}>
              Go to Requisitions to open one
            </button>
          )}
        </div>
      )}

      <Card
        title="Candidate pipeline"
        actions={
          <div className="inline" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn sm primary"
              disabled={!openReqs.length}
              title={openReqs.length ? 'Add a new candidate' : 'Cannot add candidate: no open requisitions available'}
              onClick={() => open({ kind: 'add' })}
            >
              + Add Candidate
            </button>
          </div>
        }
      >
        {/* Filters and search toolbar */}
        <div className="filters" style={{ marginBottom: 16 }}>
          <input
            type="search"
            placeholder="Search candidates (name, email, skills, role)…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search candidates"
          />

          <select
            id="pipe-req"
            value={rid}
            onChange={(e) => setRid(e.target.value)}
            aria-label="Filter by requisition"
          >
            <option value="">All requisitions ({reqs.data?.items?.length || 0})</option>
            {(reqs.data?.items || []).map((r: any) => (
              <option key={r._id} value={r._id}>
                {r.code} · {r.title} ({r.status})
              </option>
            ))}
          </select>

          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            aria-label="Filter by stage"
          >
            <option value="">All stages</option>
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            aria-label="Filter by source"
          >
            <option value="">All sources</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={ratingFilter}
            onChange={(e) => setRatingFilter(e.target.value)}
            aria-label="Filter by rating"
          >
            <option value="">All ratings</option>
            <option value="1">Rated (1★+)</option>
            <option value="3">3★ & above</option>
            <option value="4">4★ & above</option>
            <option value="5">5★ only</option>
          </select>

          <select
            value={coolingFilter}
            onChange={(e) => setCoolingFilter(e.target.value)}
            aria-label="Filter by cooling period status"
          >
            <option value="">All cooling states</option>
            <option value="active">Cooling-off Active</option>
            <option value="eligible_again">Eligible Again</option>
          </select>

          {hasActiveFilters && (
            <button className="btn sm ghost" onClick={clearAllFilters}>
              Clear filters
            </button>
          )}

          <span className="sm muted" style={{ marginLeft: 'auto' }}>
            Showing {filteredCandidates.length} of {allCandidates.length} candidate{allCandidates.length === 1 ? '' : 's'}
          </span>
        </div>

        <Async q={q}>
          {() => {
            if (allCandidates.length === 0) {
              return (
                <Empty>
                  <p style={{ fontWeight: 600, fontSize: '1rem', marginBottom: 6 }}>
                    No candidates in the recruitment pipeline yet.
                  </p>
                  <p className="sm muted" style={{ maxWidth: 440, margin: '0 auto 16px auto' }}>
                    {openReqs.length
                      ? 'Add your first candidate to start tracking resumes, interview feedback, and job offers.'
                      : 'Open a job requisition first before adding candidates.'}
                  </p>
                  {openReqs.length ? (
                    <button className="btn primary" onClick={() => open({ kind: 'add' })}>
                      + Add Candidate
                    </button>
                  ) : onGoToReqs ? (
                    <button className="btn primary" onClick={onGoToReqs}>
                      Open a requisition
                    </button>
                  ) : null}
                </Empty>
              );
            }

            if (filteredCandidates.length === 0) {
              return (
                <Empty>
                  <p style={{ fontWeight: 600, marginBottom: 6 }}>No candidates match the selected filters.</p>
                  <p className="sm muted" style={{ marginBottom: 12 }}>
                    Try searching with different terms or clearing your filters.
                  </p>
                  <button className="btn sm" onClick={clearAllFilters}>
                    Reset all filters
                  </button>
                </Empty>
              );
            }

            // Kanban board view
            return (
              <div className="kanban-wrap">
                <div className="kanban">
                  {STAGES.map((s) => {
                    const cs = filteredCandidates.filter((c: any) => c.stage === s);
                    const nextTarget = NEXT_STAGE[s];
                    return (
                      <div className="kcol" key={s}>
                        <h4>
                          <span>{s}</span>
                          <span
                            style={{
                              background: 'var(--panel, #222)',
                              padding: '2px 7px',
                              borderRadius: 12,
                              fontWeight: 600,
                            }}
                          >
                            {cs.length}
                          </span>
                        </h4>
                        {cs.length === 0 && (
                          <div
                            style={{
                              padding: '16px 8px',
                              textAlign: 'center',
                              color: 'var(--muted)',
                              fontSize: '0.8rem',
                              border: '1px dashed var(--line-2, #333)',
                              borderRadius: 6,
                            }}
                          >
                            No candidates
                          </div>
                        )}
                        {cs.map((c: any) => {
                          const offer = candidateOfferMap.get(c._id);
                          const isOfferAccepted = offer?.status === 'Accepted';
                          const isBusy = busyCandidateId === c._id;

                          return (
                            <div className="kcard" key={c._id}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                                <button
                                  className="link"
                                  style={{ fontWeight: 700, fontSize: '0.92rem', padding: 0, textAlign: 'left', textDecoration: 'none' }}
                                  onClick={() => open({ kind: 'details', c })}
                                >
                                  {c.name}
                                </button>
                                {c.rating ? (
                                  <span title={`${c.rating} stars`} style={{ color: 'var(--accent, #f59e0b)', fontSize: '0.8rem' }}>
                                    {'★'.repeat(c.rating)}
                                  </span>
                                ) : null}
                              </div>

                              <span className="muted sm">
                                {c.requisitionId?.code || '—'} · {c.requisitionId?.title || 'Unknown role'}
                              </span>

                              <div className="sm" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 8px', alignItems: 'center' }}>
                                <a href={`mailto:${c.email}`} className="muted" style={{ textDecoration: 'none' }}>
                                  {c.email}
                                </a>
                                {c.phone && <span className="muted">· {c.phone}</span>}
                              </div>

                              {(c.source || c.coolingStatus === 'active' || c.coolingStatus === 'expired' || c.coolingStatus === 'removed') && (
                                <div style={{ display: 'flex', justifyContent: 'flex-start', alignItems: 'center', fontSize: '0.8rem', marginTop: 2, gap: 6, flexWrap: 'wrap' }}>
                                  {c.source && (
                                    <span className="pill info sm" style={{ fontSize: '0.72rem', padding: '1px 6px' }}>
                                      {c.source}
                                    </span>
                                  )}
                                  {c.coolingStatus === 'active' && (
                                    <span
                                      className="pill warn sm"
                                      style={{ fontSize: '0.72rem', padding: '1px 6px' }}
                                      title={c.coolingReason || 'Candidate cooling-off active'}
                                    >
                                      Cooling-off Active · {c.remainingCoolingDays ?? 0}d left
                                    </span>
                                  )}
                                  {(c.coolingStatus === 'expired' || c.coolingStatus === 'removed') && (
                                    <span className="pill good sm" style={{ fontSize: '0.72rem', padding: '1px 6px' }}>
                                      Eligible Again
                                    </span>
                                  )}
                                </div>
                              )}

                              {c.notes && (
                                <div
                                  style={{
                                    fontSize: '0.78rem',
                                    color: 'var(--muted)',
                                    background: 'var(--sunk, rgba(0,0,0,0.15))',
                                    padding: '4px 6px',
                                    borderRadius: 4,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                  title={c.notes}
                                >
                                  📝 {c.notes}
                                </div>
                              )}

                              {/* Offer stage helper badges */}
                              {s === 'Offer' && (
                                <div
                                  style={{
                                    background: isOfferAccepted ? 'rgba(16, 185, 129, 0.12)' : 'var(--sunk)',
                                    border: `1px solid ${isOfferAccepted ? 'var(--good, #10b981)' : 'var(--line)'}`,
                                    borderRadius: 6,
                                    padding: '6px 8px',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 4,
                                    fontSize: '0.78rem',
                                  }}
                                >
                                  {offer ? (
                                    <>
                                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        <span>Offer: <Pill>{offer.status}</Pill></span>
                                        <div className="inline" style={{ gap: 6 }}>
                                          <button
                                            className="link sm"
                                            onClick={() => open({ kind: 'viewOffer', id: offer._id })}
                                          >
                                            {offer.status === 'Draft' ? 'Edit letter' : 'View'}
                                          </button>
                                          {(offer.status === 'Withdrawn' || offer.status === 'Declined') && (
                                            <button
                                              className="btn sm"
                                              style={{ fontSize: '0.72rem', padding: '2px 6px' }}
                                              onClick={() => open({ kind: 'draftOffer', c })}
                                            >
                                              + New offer
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                      {isOfferAccepted && (
                                        <div style={{ color: 'var(--good, #10b981)', fontWeight: 600 }}>
                                          ✓ Accepted — Ready to hire
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <span className="muted">No letter drafted</span>
                                      <button
                                        className="btn sm"
                                        style={{ fontSize: '0.72rem', padding: '2px 6px' }}
                                        onClick={() => open({ kind: 'draftOffer', c })}
                                      >
                                        + Draft offer
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Resume action if attached */}
                              {(c.resumeFileId || c.resumeDraftId) && (
                                <div>
                                  <button
                                    className="link sm"
                                    onClick={() => act(() => openCandidateResume(c))}
                                  >
                                    📄 View Resume
                                  </button>
                                </div>
                              )}

                              {/* Card stage action buttons */}
                              <div className="inline" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                                {nextTarget && (
                                  <button
                                    className="btn sm primary"
                                    disabled={isBusy}
                                    style={{ flex: 1, minWidth: 80, fontSize: '0.8rem' }}
                                    onClick={() => handleStageMove(c._id, c.name, nextTarget)}
                                  >
                                    {isBusy ? 'Moving…' : `${nextTarget} →`}
                                  </button>
                                )}

                                {s === 'Offer' && (
                                  <button
                                    className={`btn sm ${isOfferAccepted ? 'primary' : 'ghost'}`}
                                    style={{ flex: 1, minWidth: 80, fontSize: '0.8rem' }}
                                    title={isOfferAccepted ? 'Finalize hiring' : 'Needs an accepted offer first'}
                                    onClick={() => {
                                      if (!offer || offer.status === 'Withdrawn' || offer.status === 'Declined') {
                                        open({ kind: 'draftOffer', c });
                                      } else if (!isOfferAccepted) {
                                        open({ kind: 'viewOffer', id: offer._id });
                                      } else {
                                        open({ kind: 'hire', c });
                                      }
                                    }}
                                  >
                                    {isOfferAccepted
                                      ? 'Hire ✓'
                                      : !offer || offer.status === 'Withdrawn' || offer.status === 'Declined'
                                        ? 'Draft new offer'
                                        : 'Review offer'}
                                  </button>
                                )}

                                {s === 'Rejected' && (
                                  <button
                                    className="btn sm"
                                    disabled={isBusy}
                                    style={{ flex: 1, fontSize: '0.8rem' }}
                                    onClick={() => handleStageMove(c._id, c.name, 'Applied')}
                                  >
                                    Reconsider ↺
                                  </button>
                                )}

                                {/* Secondary stage dropdown if multiple moves available */}
                                {MOVES[s].length > 1 && (
                                  <select
                                    id={`mv-${c._id}`}
                                    value=""
                                    disabled={isBusy}
                                    aria-label={`Move ${c.name} to stage`}
                                    style={{ fontSize: '0.8rem', padding: '4px 6px', width: 'auto' }}
                                    onChange={(e) => {
                                      if (e.target.value) {
                                        handleStageMove(c._id, c.name, e.target.value);
                                      }
                                    }}
                                  >
                                    <option value="">Move…</option>
                                    {MOVES[s].map((m) => (
                                      <option key={m} value={m}>
                                        {m}
                                      </option>
                                    ))}
                                  </select>
                                )}

                                <button
                                  className="btn sm ghost"
                                  onClick={() => open({ kind: 'notes', c })}
                                  title="Add notes or update rating"
                                >
                                  Notes
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          }}
        </Async>
      </Card>

      {/* Modal: Add Candidate */}
      {dlg?.kind === 'add' && (
        <FormModal
          title="Add new candidate"
          onClose={close}
          initial={{
            requisitionId: rid && openReqs.some((r: any) => r._id === rid) ? rid : openReqs[0]?._id,
            source: 'Referral',
          }}
          fields={[
            {
              n: 'requisitionId',
              l: 'Job Requisition',
              t: 'select',
              req: true,
              o: openReqs.map((r: any) => [r._id, `${r.code} · ${r.title} (${r.dept})`]),
            },
            { n: 'name', l: 'Full name', req: true, ph: 'Candidate legal name' },
            { n: 'email', l: 'Email address', t: 'email', req: true, ph: 'candidate@example.com' },
            { n: 'phone', l: 'Mobile number (10 digits)', ph: '9876543210' },
            {
              n: 'source',
              l: 'Source of application',
              t: 'select',
              o: SOURCES,
            },
            {
              n: 'resume',
              l: 'Résumé document (PDF/DOCX, up to 5 MB)',
              t: 'file',
              accept: '.pdf,.docx',
              full: true,
            },
            {
              n: 'notes',
              l: 'Initial screening notes / Key skills',
              t: 'textarea',
              ph: 'Key experience, tech stack, notice period, location preferences…',
            },
          ]}
          onSubmit={async (v) => {
            let resumeFileId: string | undefined;
            let resumeDraftId: string | undefined;
            if (v.resume) {
              if (storage?.enabled) {
                resumeFileId = await uploadFile(v.resume, 'resume');
              } else {
                const fd = new FormData();
                fd.append('resumes', v.resume);
                if (v.requisitionId) fd.append('requisitionId', v.requisitionId);
                const uploaded = await postFormData<{ items?: Array<{ _id: string; status: string; errorMessage?: string }> }>(
                  '/talent/resumes/upload',
                  fd
                );
                const item = uploaded?.items?.[0];
                if (!item?._id) {
                  throw new Error(item?.errorMessage || 'Failed to upload résumé file.');
                }
                if (item.status === 'failed' && item.errorMessage) {
                  throw new Error(item.errorMessage);
                }
                resumeDraftId = item._id;
              }
            }
            try {
              await act(
                () =>
                  post('/talent/candidates', {
                    requisitionId: v.requisitionId,
                    name: v.name,
                    email: v.email,
                    phone: v.phone || undefined,
                    source: v.source,
                    notes: v.notes,
                    resumeFileId,
                    resumeDraftId,
                  }),
                'Candidate added to pipeline'
              );
            } catch (err: any) {
              if (err instanceof ApiError && err.details?.cooling) {
                const info = err.details.cooling;
                const prev = info.requisitionCode ? `${info.requisitionCode} (${info.requisitionTitle})` : info.requisitionTitle || 'Previous role';
                const rej = info.rejectedAt ? fdate(info.rejectedAt) : '—';
                const elig = info.eligibleDate ? fdate(info.eligibleDate) : '—';
                throw new Error(
                  `Cooling-off Active (${info.remainingDays} day(s) remaining) — Previous application: ${prev}, rejected on ${rej}, eligible on ${elig}.\nCandidate message: "${info.candidateMessage}"`
                );
              }
              throw err;
            }
          }}
        />
      )}

      {/* Modal: Candidate Details Review */}
      {dlg?.kind === 'details' && (
        <Modal title={`Candidate: ${dlg.c.name}`} onClose={close} wide>
          <div className="stack" style={{ gap: 16 }}>
            <div className="inline" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <Pill>{dlg.c.stage}</Pill>
                <span className="muted sm" style={{ marginLeft: 8 }}>
                  Applied to <b>{dlg.c.requisitionId?.title || '—'}</b> ({dlg.c.requisitionId?.code})
                </span>
              </div>
              <div className="inline" style={{ gap: 6 }}>
                <button
                  className="btn sm"
                  onClick={() => {
                    const c = dlg.c;
                    close();
                    open({ kind: 'notes', c });
                  }}
                >
                  ✎ Edit notes & rating
                </button>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 12,
                background: 'var(--sunk)',
                padding: 12,
                borderRadius: 8,
              }}
            >
              <div>
                <span className="sm muted" style={{ display: 'block' }}>Email</span>
                <a href={`mailto:${dlg.c.email}`}>{dlg.c.email}</a>
              </div>
              <div>
                <span className="sm muted" style={{ display: 'block' }}>Phone</span>
                {dlg.c.phone ? <a href={`tel:${dlg.c.phone}`}>{dlg.c.phone}</a> : '—'}
              </div>
              <div>
                <span className="sm muted" style={{ display: 'block' }}>Rating</span>
                {dlg.c.rating ? (
                  <span style={{ color: 'var(--accent, #f59e0b)' }}>
                    {'★'.repeat(dlg.c.rating)} ({dlg.c.rating}/5)
                  </span>
                ) : (
                  'Not rated'
                )}
              </div>
              <div>
                <span className="sm muted" style={{ display: 'block' }}>Source</span>
                {dlg.c.source || '—'}
              </div>
              <div>
                <span className="sm muted" style={{ display: 'block' }}>Department</span>
                {dlg.c.requisitionId?.dept || '—'}
              </div>
            </div>

            {(dlg.c.resumeFileId || dlg.c.resumeDraftId) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 6 }}>
                <span>📄 <b>Résumé attached</b></span>
                <button
                  className="btn sm ghost"
                  onClick={() => act(() => openCandidateResume(dlg.c))}
                >
                  Download / View file
                </button>
              </div>
            )}

            {dlg.c.coolingStatus === 'active' && (
              <div className="alert warn" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', width: '100%' }}>
                  <div>
                    <b>Cooling-off Active</b>{' '}
                    <span className="pill warn sm" style={{ marginLeft: 6 }}>
                      {dlg.c.remainingCoolingDays ?? 0} day{dlg.c.remainingCoolingDays === 1 ? '' : 's'} remaining
                    </span>
                  </div>
                  {canRemoveCooling && (
                    <button
                      className="btn sm ghost"
                      onClick={() => {
                        const c = dlg.c;
                        close();
                        open({ kind: 'removeCooling', c });
                      }}
                    >
                      Remove Cooling-off
                    </button>
                  )}
                </div>
                <div className="sm" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, width: '100%' }}>
                  <div><span className="muted">Rejected on:</span> <b>{dlg.c.rejectedAt ? fdate(dlg.c.rejectedAt) : '—'}</b></div>
                  <div><span className="muted">Cooling duration:</span> <b>{dlg.c.coolingDurationDays || 90} days</b></div>
                  <div><span className="muted">Eligible again on:</span> <b>{dlg.c.coolingPeriodUntil ? fdate(dlg.c.coolingPeriodUntil) : '—'}</b></div>
                </div>
                {dlg.c.rejectionReason && (
                  <div className="sm"><span className="muted">Rejection reason:</span> {dlg.c.rejectionReason}</div>
                )}
              </div>
            )}

            {(dlg.c.coolingStatus === 'expired' || dlg.c.coolingStatus === 'removed') && (
              <div className="alert good" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div>
                  <b>Eligible Again</b>{' '}
                  <span className="sm">
                    {dlg.c.coolingStatus === 'removed'
                      ? `— Cooling-off manually removed on ${dlg.c.coolingRemovedAt ? fdate(dlg.c.coolingRemovedAt) : '—'}${dlg.c.coolingRemovalReason ? ` (${dlg.c.coolingRemovalReason})` : ''}.`
                      : `— Previous cooling period ended on ${dlg.c.coolingPeriodUntil ? fdate(dlg.c.coolingPeriodUntil) : '—'}.`}
                  </span>
                </div>
              </div>
            )}

            {Array.isArray(dlg.c.coolingHistory) && dlg.c.coolingHistory.length > 0 && (
              <details>
                <summary className="sm" style={{ cursor: 'pointer', fontWeight: 600 }}>
                  Cooling-off history ({dlg.c.coolingHistory.length})
                </summary>
                <div className="stack" style={{ gap: 8, marginTop: 8 }}>
                  {[...dlg.c.coolingHistory].reverse().map((h: any, idx: number) => (
                    <div
                      key={idx}
                      style={{
                        border: '1px solid var(--line)',
                        borderRadius: 6,
                        padding: '8px 10px',
                        background: 'var(--sunk)',
                        fontSize: '0.84rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <b>{h.requisitionCode ? `${h.requisitionCode} · ${h.requisitionTitle}` : h.requisitionTitle || 'Application'}</b>
                        <Pill kind={h.status === 'active' ? 'warn' : 'good'}>
                          {h.status === 'active' ? 'Active' : h.status === 'removed' ? 'Removed' : 'Expired'}
                        </Pill>
                      </div>
                      <div className="sm muted" style={{ marginTop: 4 }}>
                        Rejected: {h.rejectedAt ? fdate(h.rejectedAt) : '—'} · Duration: {h.durationDays} days · Eligible: {h.coolingUntil ? fdate(h.coolingUntil) : '—'}
                      </div>
                      {h.reason && <div className="sm" style={{ marginTop: 2 }}>Reason: {h.reason}</div>}
                      {h.status === 'removed' && (
                        <div className="sm muted" style={{ marginTop: 2 }}>
                          Removed {h.removedAt ? `on ${fdate(h.removedAt)}` : ''} {h.removedByName ? `by ${h.removedByName}` : ''}: {h.removalReason}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}

            <div>
              <span className="sm muted" style={{ display: 'block', marginBottom: 4 }}>Interview feedback & notes:</span>
              <div
                style={{
                  background: 'var(--panel)',
                  border: '1px solid var(--line)',
                  borderRadius: 6,
                  padding: 12,
                  whiteSpace: 'pre-wrap',
                  minHeight: 60,
                  fontSize: '0.88rem',
                }}
              >
                {dlg.c.notes || <span className="muted">No notes recorded yet.</span>}
              </div>
            </div>

            {/* If candidate is at Offer stage, show linked offer details */}
            {(() => {
              const offer = candidateOfferMap.get(dlg.c._id);
              if (!offer && dlg.c.stage !== 'Offer') return null;
              return (
                <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <b>Formal Offer Letter</b>
                    {offer && <Pill>{offer.status}</Pill>}
                  </div>
                  {offer ? (
                    <div style={{ fontSize: '0.86rem', display: 'grid', gap: 6 }}>
                      <div>Role: <b>{offer.designation}</b> ({offer.dept}) · Joining: <b>{fdate(offer.joiningDate)}</b></div>
                      <div>Annual CTC: <b>{inr(offer.ctcPaise)}</b> · Versions: {offer.versions?.length || 1}</div>
                      <div className="inline" style={{ gap: 8, marginTop: 4 }}>
                        <button
                          className="btn sm primary"
                          onClick={() => {
                            const oId = offer._id;
                            close();
                            open({ kind: 'viewOffer', id: oId });
                          }}
                        >
                          Open offer editor
                        </button>
                        {offer.status === 'Accepted' && dlg.c.stage === 'Offer' && (
                          <button
                            className="btn sm"
                            onClick={() => {
                              const c = dlg.c;
                              close();
                              open({ kind: 'hire', c });
                            }}
                          >
                            Proceed to Hire →
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="inline" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="muted sm">No offer letter has been drafted yet.</span>
                      <button
                        className="btn sm primary"
                        onClick={() => {
                          const c = dlg.c;
                          close();
                          open({ kind: 'draftOffer', c });
                        }}
                      >
                        + Draft offer letter
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="dlg-actions">
              <button className="btn ghost" onClick={close}>
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Edit Notes and Rating */}
      {dlg?.kind === 'notes' && (
        <FormModal
          title={`Notes & Rating: ${dlg.c.name}`}
          onClose={close}
          initial={{
            rating: String(dlg.c.rating || '0'),
            notes: dlg.c.notes || '',
          }}
          fields={[
            {
              n: 'rating',
              l: 'Candidate rating',
              t: 'select',
              o: [
                ['0', 'Not rated'],
                ['1', '1 ★ — Poor match'],
                ['2', '2 ★★ — Fair match'],
                ['3', '3 ★★★ — Good candidate'],
                ['4', '4 ★★★★ — Very strong'],
                ['5', '5 ★★★★★ — Exceptional hire'],
              ],
            },
            {
              n: 'notes',
              l: 'Interview feedback & assessment notes',
              t: 'textarea',
              ph: 'Add interview takeaways, strengths, concerns, and recommended level…',
            },
          ]}
          onSubmit={(v) =>
            act(
              () =>
                patch(`/talent/candidates/${dlg.c._id}`, {
                  rating: Number(v.rating),
                  notes: v.notes,
                  expectedCtc: Number(v.expectedCtc || 0),
                }),
              'Candidate feedback saved'
            )
          }
        />
      )}

      {/* Confirmation: Rejection with reason */}
      {dlg?.kind === 'reject' && (
        <FormModal
          title={`Reject candidate: ${dlg.c.name}`}
          ok="Confirm Rejection"
          onClose={close}
          initial={{ reason: '' }}
          intro={
            <div className="alert bad" style={{ marginBottom: 12 }}>
              Are you sure you want to move <b>{dlg.c.name}</b> to the <b>Rejected</b> stage?
              {coolingPolicyQ.data?.enabled !== false
                ? ` Confirming rejection will start a ${coolingPolicyQ.data?.durationDays || 90}-day cooling-off period (${coolingPolicyQ.data?.scope === 'same_position' ? 'same job position only' : 'all job openings'}).`
                : ' Cooling period enforcement is currently disabled in Recruitment Settings.'}
            </div>
          }
          fields={[
            {
              n: 'reason',
              l: 'Rejection reason / Feedback',
              t: 'textarea',
              req: true,
              ph: 'e.g. Experience did not match role requirements; insufficient system design depth…',
            },
          ]}
          onSubmit={async (v) => {
            const currentNotes = dlg.c.notes ? `${dlg.c.notes}\n\n` : '';
            const rejectionNote = `${currentNotes}[Rejected on ${fdate(todayIST())}]: ${v.reason}`;
            await patch(`/talent/candidates/${dlg.c._id}`, { notes: rejectionNote });
            await act(
              () => post(`/talent/candidates/${dlg.c._id}/stage`, { stage: 'Rejected', reason: v.reason }),
              `${dlg.c.name} moved to Rejected`
            );
          }}
        />
      )}

      {/* Confirmation: Remove Cooling-off Restriction */}
      {dlg?.kind === 'removeCooling' && (
        <FormModal
          title={`Remove Cooling-off: ${dlg.c.name}`}
          ok="Remove Cooling-off"
          onClose={close}
          initial={{ reason: '' }}
          intro={
            <div className="alert warn" style={{ marginBottom: 12 }}>
              <b>{dlg.c.name}</b> currently has an active cooling-off restriction until{' '}
              <b>{dlg.c.coolingPeriodUntil ? fdate(dlg.c.coolingPeriodUntil) : '—'}</b> ({dlg.c.remainingCoolingDays ?? 0} days remaining).
              Please confirm and record a reason before removing this restriction. This action is recorded in the audit log.
            </div>
          }
          fields={[
            {
              n: 'reason',
              l: 'Reason for removing cooling-off restriction',
              t: 'textarea',
              req: true,
              ph: 'e.g. Approved exception for a specialized opening / updated portfolio review…',
            },
          ]}
          onSubmit={async (v) => {
            await act(
              () => post(`/talent/candidates/${dlg.c._id}/cooling/remove`, { reason: v.reason }),
              `Cooling-off removed for ${dlg.c.name}`
            );
          }}
        />
      )}

      {/* Alert Modal: Cooling Block Details on Stage Reconsider */}
      {dlg?.kind === 'coolingBlocked' && (
        <Modal title="Cooling-off Period Active" onClose={close}>
          <div className="stack" style={{ gap: 12 }}>
            <div className="alert bad">
              <b>{dlg.candidateName}</b> is currently within a cooling-off restriction and cannot re-enter the pipeline.
            </div>
            <div className="sm" style={{ display: 'grid', gap: 6, padding: 12, borderRadius: 8, background: 'var(--sunk)', border: '1px solid var(--line)' }}>
              <div><span className="muted">Previous application:</span> <b>{dlg.cooling.requisitionCode ? `${dlg.cooling.requisitionCode} · ${dlg.cooling.requisitionTitle}` : dlg.cooling.requisitionTitle || '—'}</b></div>
              <div><span className="muted">Rejection date:</span> <b>{dlg.cooling.rejectedAt ? fdate(dlg.cooling.rejectedAt) : '—'}</b></div>
              <div><span className="muted">Eligible reapplication date:</span> <b>{dlg.cooling.eligibleDate ? fdate(dlg.cooling.eligibleDate) : '—'}</b> ({dlg.cooling.remainingDays} day{dlg.cooling.remainingDays === 1 ? '' : 's'} remaining)</div>
            </div>
            <div className="sm" style={{ padding: 10, borderRadius: 6, border: '1px solid var(--line)', background: 'var(--panel)' }}>
              <div className="muted" style={{ marginBottom: 4 }}>Candidate notification message:</div>
              <div>{dlg.cooling.candidateMessage}</div>
            </div>
            <div className="dlg-actions">
              <button className="btn primary" onClick={close}>Close</button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Hire Candidate */}
      {dlg?.kind === 'hire' && (
        <FormModal
          title={`Hire ${dlg.c.name}`}
          ok="Hire & Create Employee"
          onClose={close}
          initial={{
            role: 'employee',
            state: settings.data?.workStates?.[0] || 'Tamil Nadu',
            managerId: '',
          }}
          intro={
            <p>
              Requires an <b>accepted</b> formal offer. One atomic operation creates the employee record
              (department, designation, joining date, and CTC from the offer), a login setup invitation,
              the onboarding checklist, automatic benefits, and fills one requisition opening.
            </p>
          }
          fields={[
            {
              n: 'managerId',
              l: 'Reporting manager',
              t: 'select',
              o: emps.opts('Requisition hiring manager'),
            },
            {
              n: 'role',
              l: 'Access role',
              t: 'select',
              o: [
                ['employee', 'Employee'],
                ['manager', 'Manager'],
                ['hr', 'HR admin'],
              ],
            },
            {
              n: 'state',
              l: 'Work state (statutory compliance)',
              t: 'select',
              o: settings.data?.workStates || ['Tamil Nadu', 'Karnataka', 'Maharashtra', 'Telangana'],
            },
            { n: 'dob', l: 'Date of birth', t: 'date' },
            {
              n: 'gender',
              l: 'Gender',
              t: 'select',
              o: ['', 'Female', 'Male', 'Non-binary', 'Prefer not to say'],
            },
          ]}
          onSubmit={async (v) => {
            const r = await act(
              () =>
                post(`/talent/candidates/${dlg.c._id}/hire`, {
                  ...v,
                  managerId: v.managerId || undefined,
                }),
              'Candidate hired successfully'
            );
            setHired(r);
          }}
        />
      )}

      {/* Modal: Quick Draft Offer from Card */}
      {dlg?.kind === 'draftOffer' && (
        <FormModal
          title={`Draft offer letter for ${dlg.c.name}`}
          onClose={close}
          initial={{
            template: (() => {
              const dept = String(dlg.c.requisitionId?.dept || '').toLowerCase();
              if (dept.includes('eng')) return 'engineering';
              if (dept.includes('sale') || dept.includes('business')) return 'sales';
              if (dept.includes('hr') || dept.includes('human')) return 'hr';
              if (dept.includes('fin') || dept.includes('account')) return 'finance';
              if (dept.includes('legal')) return 'legal';
              if (dept.includes('manage')) return 'management';
              return 'general';
            })(),
            designation: dlg.c.requisitionId?.title || '',
            joiningDate: todayIST(),
            ctc: dlg.c.expectedCtcPaise ? dlg.c.expectedCtcPaise / 100 : '',
          }}
          fields={[
            {
              n: 'template',
              l: 'Offer letter template',
              t: 'select',
              req: true,
              o: [
                ['general', 'General'],
                ['engineering', 'Engineering'],
                ['sales', 'Sales'],
                ['hr', 'HR'],
                ['finance', 'Finance'],
                ['legal', 'Legal'],
                ['management', 'Management'],
              ],
            },
            { n: 'designation', l: 'Designation / Title', req: true },
            { n: 'location', l: 'Work location', ph: 'e.g. Chennai' },
            { n: 'joiningDate', l: 'Expected joining date', t: 'date', min: todayIST(), req: true },
            { n: 'ctc', l: 'Annual CTC (₹)', t: 'number', min: 1, req: true },
          ]}
          onSubmit={async (v) => {
            const o: any = await act(
              () =>
                post('/talent/offers', {
                  candidateId: dlg.c._id,
                  ...v,
                  template: v.template || 'general',
                  ctc: Number(v.ctc),
                }),
              'Offer drafted successfully'
            );
            close();
            open({ kind: 'viewOffer', id: o._id });
          }}
        />
      )}

      {/* Modal: View Offer in Editor */}
      {dlg?.kind === 'viewOffer' && <OfferEditor id={dlg.id} onClose={close} />}
    </>
  );
}

// ---------------- Helper for HTML Offer Preview ----------------
function letterHtml(o: any, body: string) {
  const esc = (s: string) => s.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Offer letter - ${esc(o.candidateId?.name || '')}</title><style>body{font-family:'IBM Plex Sans',Arial,sans-serif;max-width:720px;margin:40px auto;line-height:1.6;color:#1b1a17;white-space:pre-wrap}</style></head><body>${esc(body)}</body></html>`;
}

// ---------------- OfferEditor Component ----------------
function OfferEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useGet<any>('/talent/offers');
  const o = q.data?.items.find((x: any) => x._id === id);
  const act = useAction();
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [emailConfirm, setEmailConfirm] = useState(false);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [updateCandidateEmail, setUpdateCandidateEmail] = useState(true);
  const [editingJoining, setEditingJoining] = useState(false);
  const [newJoiningDate, setNewJoiningDate] = useState('');

  if (!o) return <Modal title="Offer" onClose={onClose}><p>Loading offer details…</p></Modal>;
  const latest = o.versions[o.versions.length - 1];
  const body = text ?? latest.body;

  const run = async (label: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(label);
    setErr('');
    try {
      const res = await act(fn, msg);
      setText(null);
      return res;
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Action failed.');
      throw e;
    } finally {
      setBusy('');
    }
  };

  return (
    <Modal title={`Offer: ${o.candidateId?.name}`} onClose={onClose} wide>
      <div className="stack" style={{ gap: 14 }}>
        <div className="inline" style={{ gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <Pill>{o.status}</Pill>
          <span className="muted sm">
            {o.designation} · {o.dept} · joins {fdate(o.joiningDate)} · {inr(o.ctcPaise)} CTC · version {latest.n} ({latest.source})
          </span>
          {(o.status === 'Draft' || o.status === 'Sent') && !editingJoining && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setNewJoiningDate(o.joiningDate || todayIST());
                setEditingJoining(true);
              }}
            >
              Edit joining date
            </button>
          )}
        </div>

        {editingJoining && (
          <div
            className="inline"
            style={{
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid var(--line)',
              background: 'var(--sunk)',
            }}
          >
            <label htmlFor="edit-offer-joining" className="sm" style={{ fontWeight: 600 }}>
              New joining date:
            </label>
            <input
              id="edit-offer-joining"
              type="date"
              min={todayIST()}
              value={newJoiningDate}
              onChange={(e) => setNewJoiningDate(e.target.value)}
            />
            <button
              type="button"
              className="btn sm primary"
              disabled={!newJoiningDate || !!busy}
              onClick={async () => {
                await run(
                  'joiningDate',
                  () => patch(`/talent/offers/${o._id}/joining-date`, { joiningDate: newJoiningDate }),
                  o.status === 'Draft'
                    ? 'Joining date updated and offer letter refreshed'
                    : 'Joining date updated'
                );
                setEditingJoining(false);
              }}
            >
              {busy === 'joiningDate' ? 'Saving…' : 'Save date'}
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setEditingJoining(false)}>
              Cancel
            </button>
          </div>
        )}

        {o.status === 'Draft' ? (
          <>
            <label htmlFor="offer-body" className="sr-only">Letter text</label>
            <textarea
              id="offer-body"
              className="letter"
              rows={16}
              value={body}
              onChange={(e) => setText(e.target.value)}
              placeholder="Offer letter body content…"
            />
          </>
        ) : (
          <pre className="letter">{body}</pre>
        )}

        {err && <div className="form-err" role="alert">{err}</div>}

        <div className="dlg-actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
          <button
            className="btn ghost"
            onClick={() =>
              act(
                () =>
                  download(
                    `/talent/offers/${o._id}/pdf`,
                    `Offer-Letter-${(o.candidateId?.name || 'candidate').replace(/\W+/g, '-')}.pdf`
                  ),
                'Offer PDF downloaded'
              )
            }
          >
            Download PDF
          </button>
          <button
            className="btn ghost"
            onClick={() =>
              saveBlob(
                new Blob([letterHtml(o, body)], { type: 'text/html' }),
                `offer-${(o.candidateId?.name || 'candidate').replace(/\W+/g, '-')}-v${latest.n}.html`
              )
            }
          >
            Download HTML
          </button>

          {/* Email offer letter button */}
          {(o.status === 'Draft' || o.status === 'Sent') && (
            <button
              className="btn primary"
              disabled={!!busy || text !== null}
              title={text !== null ? 'Save edits first' : 'Send formal letter with PDF attachment via SMTP'}
              onClick={() => {
                setRecipientEmail(o.candidateId?.email || '');
                setUpdateCandidateEmail(true);
                setEmailConfirm(true);
              }}
            >
              {busy === 'sendEmail' ? 'Sending…' : 'Send via email (PDF)'}
            </button>
          )}

          {o.status === 'Draft' && (
            <>
              <button
                className="btn"
                disabled={!!busy || text === null || text === latest.body}
                onClick={() =>
                  run(
                    'save',
                    () =>
                      post(`/talent/offers/${o._id}/versions`, {
                        body,
                        expectedVersion: o.versions.length,
                      }),
                    'New version saved'
                  )
                }
              >
                {busy === 'save' ? 'Saving…' : 'Save as new version'}
              </button>
              <button
                className="btn"
                disabled={!!busy || text !== null}
                onClick={() => setConfirm('Sent')}
              >
                Mark as sent manually
              </button>
            </>
          )}

          {o.status === 'Sent' && (
            <>
              <button className="btn primary" onClick={() => setConfirm('Accepted')}>
                Candidate Accepted ✓
              </button>
              <button className="btn" onClick={() => setConfirm('Declined')}>
                Declined
              </button>
            </>
          )}

          {(o.status === 'Draft' || o.status === 'Sent') && (
            <button className="btn danger" onClick={() => setConfirm('Withdrawn')}>
              Withdraw
            </button>
          )}
        </div>

        <details>
          <summary>Version history ({o.versions.length})</summary>
          <Table
            rows={[...o.versions].reverse()}
            cols={[
              { h: 'Version', k: 'n' },
              { h: 'Source', k: 'source' },
              { h: 'Saved', f: (v: any) => fdt(v.createdAt) },
              {
                h: '',
                f: (v: any) => (
                  <button
                    className="btn sm ghost"
                    disabled={o.status !== 'Draft'}
                    onClick={() => setText(v.body)}
                  >
                    Load into editor
                  </button>
                ),
              },
            ]}
          />
        </details>
      </div>

      {/* Email dispatch modal with editable recipient email */}
      {emailConfirm && (
        <Modal title="Send offer letter via email" onClose={() => setEmailConfirm(false)}>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const target = recipientEmail.trim();
              if (!target) return;
              setEmailConfirm(false);
              await run(
                'sendEmail',
                () =>
                  post(`/talent/offers/${o._id}/send-email`, {
                    email: target,
                    updateCandidateEmail,
                  }),
                `Offer letter emailed to ${target}`,
              );
            }}
          >
            <p className="sm">
              Send the formal offer letter to <b>{o.candidateId?.name}</b> with a PDF attachment via SMTP? Once sent, the offer status will be marked <b>Sent</b>.
            </p>
            <div className="fld">
              <label>Recipient Email <span className="req">*</span></label>
              <input
                required
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="candidate@example.com"
              />
            </div>
            <label className="chk">
              <input
                type="checkbox"
                checked={updateCandidateEmail}
                onChange={(e) => setUpdateCandidateEmail(e.target.checked)}
              />
              Also update candidate's email address on file
            </label>
            <div className="dlg-actions">
              <button type="button" className="btn ghost" onClick={() => setEmailConfirm(false)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={!recipientEmail.trim() || busy === 'sendEmail'}>
                {busy === 'sendEmail' ? 'Sending…' : 'Send email now'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {confirm && (
        <Confirm
          title={`Mark offer ${confirm.toLowerCase()}`}
          onClose={() => setConfirm(null)}
          danger={confirm === 'Withdrawn' || confirm === 'Declined'}
          message={
            confirm === 'Sent'
              ? 'Mark the offer letter as sent manually. The letter will be locked from further edits.'
              : confirm === 'Declined'
                ? 'The candidate will move to Rejected.'
                : `Record that the offer was ${confirm.toLowerCase()}.`
          }
          onConfirm={() =>
            act(
              () => post(`/talent/offers/${o._id}/status`, { status: confirm }),
              `Offer marked as ${confirm.toLowerCase()}`
            )
          }
        />
      )}
    </Modal>
  );
}

// ---------------- Offers Component ----------------
function Offers() {
  const q = useGet<any>('/talent/offers');
  const cands = useGet<any>('/talent/candidates');
  const tpl = useGet<any>('/talent/offers/templates');
  const act = useAction();
  const [dlg, open, close] = useDialog<any>();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const atOffer = (cands.data?.items || []).filter((c: any) => c.stage === 'Offer');

  const filteredOffers = useMemo(() => {
    let list = q.data?.items || [];
    if (search.trim()) {
      const term = search.toLowerCase();
      list = list.filter((r: any) =>
        r.candidateId?.name?.toLowerCase().includes(term) ||
        r.designation?.toLowerCase().includes(term) ||
        r.dept?.toLowerCase().includes(term)
      );
    }
    if (statusFilter) {
      list = list.filter((r: any) => r.status === statusFilter);
    }
    return list;
  }, [q.data?.items, search, statusFilter]);

  return (
    <Card
      title="Offer letters"
      actions={
        <button
          className="btn sm primary"
          disabled={!atOffer.length}
          title={atOffer.length ? 'Draft an offer letter' : 'Move a candidate to the Offer stage first'}
          onClick={() => open({ kind: 'new' })}
        >
          + Draft offer
        </button>
      }
    >


      <div className="filters" style={{ marginBottom: 16 }}>
        <input
          type="search"
          placeholder="Search offers by candidate, designation, department…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search offers"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by offer status"
        >
          <option value="">All statuses</option>
          <option value="Draft">Draft</option>
          <option value="Sent">Sent</option>
          <option value="Accepted">Accepted</option>
          <option value="Declined">Declined</option>
          <option value="Withdrawn">Withdrawn</option>
        </select>
        {(search || statusFilter) && (
          <button
            className="btn sm ghost"
            onClick={() => {
              setSearch('');
              setStatusFilter('');
            }}
          >
            Clear filters
          </button>
        )}
        <span className="sm muted" style={{ marginLeft: 'auto' }}>
          {filteredOffers.length} offer{filteredOffers.length === 1 ? '' : 's'}
        </span>
      </div>

      <Async q={q}>
        {() => (
          <Table
            rows={filteredOffers}
            empty={
              search || statusFilter
                ? 'No offers match the selected filters.'
                : 'No offer letters drafted yet. Move a candidate to Offer stage to begin.'
            }
            cols={[
              {
                h: 'Candidate',
                f: (r: any) => (
                  <div>
                    <b>{r.candidateId?.name || '—'}</b>
                    <div className="sm muted">{r.candidateId?.email || ''}</div>
                  </div>
                ),
              },
              {
                h: 'Role & Dept',
                f: (r: any) => (
                  <>
                    {r.designation}
                    <div className="sm muted">{r.dept} · {r.location || '—'}</div>
                  </>
                ),
              },
              { h: 'Joining date', f: (r: any) => fdate(r.joiningDate) },
              { h: 'Annual CTC', f: (r: any) => inr(r.ctcPaise), num: true },
              { h: 'Versions', f: (r: any) => r.versions?.length || 1, num: true },
              { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
              {
                h: 'Actions',
                f: (r: any) => (
                  <button className="btn sm primary" onClick={() => open({ kind: 'view', id: r._id })}>
                    Open editor
                  </button>
                ),
              },
            ]}
          />
        )}
      </Async>

      {dlg?.kind === 'new' && (
        <FormModal
          title="Draft offer letter"
          onClose={close}
          initial={{
            candidateId: atOffer[0]?._id,
            template: tpl.data?.templates?.[0]?.key || 'general',
            designation: atOffer[0]?.requisitionId?.title || '',
            joiningDate: todayIST(),
            ctc: atOffer[0]?.expectedCtcPaise ? atOffer[0].expectedCtcPaise / 100 : '',
          }}
          fields={[
            {
              n: 'candidateId',
              l: 'Candidate (at Offer stage)',
              t: 'select',
              req: true,
              o: atOffer.map((c: any) => [c._id, `${c.name} · ${c.requisitionId?.title || c.requisitionId?.code}`]),
            },
            {
              n: 'template',
              l: 'Offer letter template',
              t: 'select',
              req: true,
              o: (tpl.data?.templates || []).map((t: any) => [t.key, t.label]),
            },
            { n: 'designation', l: 'Designation / Job title', req: true },
            { n: 'location', l: 'Work location' },
            { n: 'joiningDate', l: 'Joining date', t: 'date', min: todayIST(), req: true },
            { n: 'ctc', l: 'Annual CTC (₹)', t: 'number', min: 1, req: true },
          ]}
          onSubmit={async (v) => {
            const o: any = await act(
              () =>
                post('/talent/offers', {
                  ...v,
                  ctc: Number(v.ctc),
                }),
              'Offer drafted successfully'
            );
            setTimeout(() => open({ kind: 'view', id: o._id }));
          }}
        />
      )}

      {dlg?.kind === 'view' && <OfferEditor id={dlg.id} onClose={close} />}
    </Card>
  );
}

// ---------------- Main Recruitment Component ----------------
type Tab = 'resumes' | 'pipeline' | 'interviews' | 'requisitions' | 'offers' | 'settings';

export function Recruitment() {
  const [tab, setTab] = useState<Tab>('pipeline');
  const [selectedReqId, setSelectedReqId] = useState<string>('');

  const reqsQ = useGet<any>('/talent/requisitions');
  const candsQ = useGet<any>('/talent/candidates');
  const offersQ = useGet<any>('/talent/offers');

  // Summary counts
  const openReqsCount = (reqsQ.data?.items || []).filter((r: any) => r.status === 'Open').length;
  const totalCandsCount = candsQ.data?.items?.length || 0;
  const activeOffersCount = (offersQ.data?.items || []).filter((o: any) => o.status === 'Sent' || o.status === 'Accepted').length;
  const hiredCount = (candsQ.data?.items || []).filter((c: any) => c.stage === 'Hired').length;

  return (
    <>
      <PageHead
        title="Recruitment"

        actions={
          <div className="inline" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="pill info" style={{ fontSize: '0.8rem' }}>
              <b>{openReqsCount}</b> open requisitions
            </span>
            <span className="pill warn" style={{ fontSize: '0.8rem' }}>
              <b>{totalCandsCount}</b> in pipeline
            </span>
            <span className="pill info" style={{ fontSize: '0.8rem' }}>
              <b>{activeOffersCount}</b> active offers
            </span>
            <span className="pill good" style={{ fontSize: '0.8rem' }}>
              <b>{hiredCount}</b> hired
            </span>
          </div>
        }
      />

      <Tabs
        tabs={[
          ['resumes', 'Resume upload'],
          ['pipeline', `Pipeline (${totalCandsCount})`],
          ['interviews', 'Interviews'],
          ['requisitions', `Requisitions (${reqsQ.data?.items?.length || 0})`],
          ['offers', `Offers (${offersQ.data?.items?.length || 0})`],
          ['settings', 'Settings'],
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'interviews' && (
        <InterviewsTab
          onDecisionMade={() => {
            candsQ.refetch();
            offersQ.refetch();
          }}
        />
      )}

      {tab === 'resumes' && (
        <ResumeUploadTab
          onCandidateSaved={(reqId) => {
            if (reqId) setSelectedReqId(reqId);
            candsQ.refetch();
            setTab('pipeline');
          }}
        />
      )}

      {tab === 'pipeline' && (
        <Pipeline
          initialReqId={selectedReqId}
          onGoToReqs={() => setTab('requisitions')}
        />
      )}

      {tab === 'requisitions' && (
        <Requisitions
          onSelectReq={(reqId) => {
            setSelectedReqId(reqId);
            setTab('pipeline');
          }}
        />
      )}

      {tab === 'offers' && <Offers />}

      {tab === 'settings' && <CoolingSettingsPanel />}
    </>
  );
}
