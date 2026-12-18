import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Async, Card, Confirm, Empty, Modal, Pill, Table, useToast } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { del, get, patch, post, postFormData } from '../../services/api';
import { fdate, fdt } from '../../services/format';

const MAX_BYTES = 5 * 1024 * 1024;

function formatBytes(n: number) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fieldPill(status?: string) {
  if (status === 'verified') return <Pill kind="good">Verified</Pill>;
  if (status === 'extracted') return <Pill kind="info">Extracted</Pill>;
  if (status === 'needs_verification') return <Pill kind="warn">Verify</Pill>;
  return <Pill>Unavailable</Pill>;
}

function draftStatusPill(status: string) {
  if (status === 'ready') return <Pill kind="info">Verification pending</Pill>;
  if (status === 'saved') return <Pill kind="good">Saved to pipeline</Pill>;
  if (status === 'failed') return <Pill kind="bad">Extraction failed</Pill>;
  if (status === 'processing') return <Pill kind="warn">Processing</Pill>;
  return <Pill>{status}</Pill>;
}

export function ResumeUploadTab({ onCandidateSaved }: { onCandidateSaved?: (reqId?: string) => void }) {
  const toast = useToast();
  const act = useAction();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const draftsQ = useGet<{ items: any[] }>('/talent/resumes/drafts');
  const reqsQ = useGet<{ items: any[] }>('/talent/requisitions');

  const [dragOver, setDragOver] = useState(false);
  const [selectedReqId, setSelectedReqId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadResults, setUploadResults] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<any>(null);
  const [previewFileUrl, setPreviewFileUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [form, setForm] = useState<any>(null);
  const [saveReqId, setSaveReqId] = useState('');
  const [updateDupId, setUpdateDupId] = useState('');
  const [overrideCooling, setOverrideCooling] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<any>(null);
  const [manualEdit, setManualEdit] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const closePreview = useCallback(() => {
    setManualEdit(false);
    setPreviewId(null);
  }, []);

  const openReqs = useMemo(
    () => (reqsQ.data?.items || []).filter((r: any) => r.status === 'Open'),
    [reqsQ.data?.items],
  );

  const filteredDrafts = useMemo(() => {
    let list = draftsQ.data?.items || [];
    if (statusFilter) list = list.filter((d: any) => d.status === statusFilter);
    if (search.trim()) {
      const s = search.toLowerCase();
      list = list.filter(
        (d: any) =>
          d.filename?.toLowerCase().includes(s) ||
          d.extracted?.name?.toLowerCase().includes(s) ||
          d.extracted?.email?.toLowerCase().includes(s) ||
          d.extracted?.currentDesignation?.toLowerCase().includes(s) ||
          d.extracted?.currentCompany?.toLowerCase().includes(s),
      );
    }
    return list;
  }, [draftsQ.data?.items, statusFilter, search]);

  useEffect(() => {
    if (!previewId) {
      setPreviewData(null);
      setForm(null);
      if (previewFileUrl) URL.revokeObjectURL(previewFileUrl);
      setPreviewFileUrl(null);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    setUpdateDupId('');
    setOverrideCooling(false);

    (async () => {
      try {
        const d = await get<any>(`/talent/resumes/drafts/${previewId}`);
        if (cancelled) return;
        setPreviewData(d);
        setSaveReqId(d.requisitionId?._id || d.requisitionId || openReqs[0]?._id || '');
        setForm({
          name: d.extracted?.name || '',
          email: d.extracted?.email || '',
          phone: d.extracted?.phone || '',
          altPhone: d.extracted?.altPhone || '',
          location: d.extracted?.location || '',
          linkedin: d.extracted?.linkedin || '',
          portfolio: d.extracted?.portfolio || '',
          currentDesignation: d.extracted?.currentDesignation || '',
          currentCompany: d.extracted?.currentCompany || '',
          department: d.extracted?.department || '',
          experienceLabel: d.extracted?.experienceLabel || '',
          totalExperienceMonths: d.extracted?.totalExperienceMonths || 0,
          summary: d.extracted?.summary || '',
          skillsText: (d.extracted?.skills || []).join(', '),
          educationText: (d.extracted?.education || []).join('\n'),
          notes: d.notes || '',
          source: d.source || 'Resume upload',
        });

        try {
          const fileRes = await get<any>(`/talent/resumes/drafts/${previewId}/file`);
          if (!cancelled && fileRes?.contentType === 'application/pdf' && fileRes.dataBase64) {
            const bin = atob(fileRes.dataBase64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const blob = new Blob([bytes], { type: 'application/pdf' });
            const url = URL.createObjectURL(blob);
            setPreviewFileUrl((prev) => {
              if (prev) URL.revokeObjectURL(prev);
              return url;
            });
          }
        } catch {
          // preview optional; download button still works
        }
      } catch (e: any) {
        if (!cancelled) toast(e?.message || 'Could not load resume draft.');
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [previewId]);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (!arr.length) return;

    const valid: File[] = [];
    const localErrors: any[] = [];

    for (const f of arr) {
      const lower = f.name.toLowerCase();
      if (!lower.endsWith('.pdf') && !lower.endsWith('.docx')) {
        localErrors.push({ filename: f.name, size: f.size, status: 'failed', errorMessage: 'Only PDF and DOCX files are supported.' });
        continue;
      }
      if (f.size > MAX_BYTES) {
        localErrors.push({ filename: f.name, size: f.size, status: 'failed', errorMessage: 'File size exceeds the 5 MB limit.' });
        continue;
      }
      valid.push(f);
    }

    if (localErrors.length) setUploadResults((prev) => [...localErrors, ...prev].slice(0, 12));
    if (!valid.length) return;

    setUploading(true);
    try {
      const fd = new FormData();
      if (selectedReqId) fd.append('requisitionId', selectedReqId);
      valid.forEach((f) => fd.append('resumes', f));

      const json = await postFormData<any>('/talent/resumes/upload', fd);
      const items: any[] = json.items || [];
      setUploadResults((prev) => [...items, ...localErrors, ...prev].slice(0, 12));
      const readyCount = items.filter((i) => i.status === 'ready').length;
      const failCount = items.filter((i) => i.status === 'failed').length;
      toast(`Uploaded ${items.length} resume(s): ${readyCount} extracted${failCount ? `, ${failCount} failed` : ''}.`);
      await draftsQ.refetch();

      if (items.length === 1 && items[0]._id && items[0].status === 'ready') {
        setPreviewId(items[0]._id);
      }
    } catch (e: any) {
      toast(e?.message || 'Could not upload resume.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const downloadDraft = async (id: string) => {
    try {
      const f = await get<any>(`/talent/resumes/drafts/${id}/file`);
      const a = document.createElement('a');
      a.href = `data:${f.contentType};base64,${f.dataBase64}`;
      a.download = f.filename;
      a.click();
    } catch (e: any) {
      toast(e?.message || 'Download failed.');
    }
  };

  const handleSaveDraft = async () => {
    if (!previewId || !form) return;
    await act(
      () =>
        patch(`/talent/resumes/drafts/${previewId}`, {
          requisitionId: saveReqId || null,
          notes: form.notes,
          source: form.source,
          extracted: {
            name: form.name,
            email: form.email,
            phone: form.phone,
            altPhone: form.altPhone,
            location: form.location,
            linkedin: form.linkedin,
            portfolio: form.portfolio,
            currentDesignation: form.currentDesignation,
            currentCompany: form.currentCompany,
            department: form.department,
            experienceLabel: form.experienceLabel,
            totalExperienceMonths: Number(form.totalExperienceMonths) || 0,
            summary: form.summary,
            skills: String(form.skillsText || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            education: String(form.educationText || '')
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean),
          },
        }),
      'Draft changes saved',
    );
    await draftsQ.refetch();
    const refreshed = await get<any>(`/talent/resumes/drafts/${previewId}`);
    setPreviewData(refreshed);
  };

  const handleSaveCandidate = async () => {
    if (!previewId || !form) return;
    if (!saveReqId) {
      toast('Please select an open job requisition first.');
      return;
    }
    if (!form.name.trim() || !form.email.trim()) {
      toast('Candidate name and valid email address are required.');
      return;
    }
    await handleSaveDraft();
    await act(
      () =>
        post(`/talent/resumes/drafts/${previewId}/save-candidate`, {
          requisitionId: saveReqId,
          name: form.name.trim(),
          email: form.email.trim(),
          phone: form.phone.trim(),
          source: form.source || 'Resume upload',
          notes: form.notes || '',
          ...(updateDupId ? { updateCandidateId: updateDupId } : {}),
          ...(overrideCooling ? { overrideCooling: true } : {}),
        }),
      updateDupId ? 'Existing candidate updated from resume' : 'Candidate saved to recruitment pipeline',
    );
    await draftsQ.refetch();
    setPreviewId(null);
    onCandidateSaved?.(saveReqId);
  };

  const applyDraftToForm = (d: any) => {
    setPreviewData(d);
    setSaveReqId(d.requisitionId?._id || d.requisitionId || openReqs[0]?._id || '');
    setForm({
      name: d.extracted?.name || '',
      email: d.extracted?.email || '',
      phone: d.extracted?.phone || '',
      altPhone: d.extracted?.altPhone || '',
      location: d.extracted?.location || '',
      linkedin: d.extracted?.linkedin || '',
      portfolio: d.extracted?.portfolio || '',
      currentDesignation: d.extracted?.currentDesignation || '',
      currentCompany: d.extracted?.currentCompany || '',
      department: d.extracted?.department || '',
      experienceLabel: d.extracted?.experienceLabel || '',
      totalExperienceMonths: d.extracted?.totalExperienceMonths || 0,
      summary: d.extracted?.summary || '',
      skillsText: (d.extracted?.skills || []).join(', '),
      educationText: (d.extracted?.education || []).join('\n'),
      notes: d.notes || '',
      source: d.source || 'Resume upload',
    });
  };

  const handleReextract = async (id: string) => {
    const res = await act(() => post(`/talent/resumes/drafts/${id}/reextract`), 'Resume re-extracted');
    await draftsQ.refetch();
    if (previewId === id && res) {
      applyDraftToForm(res);
    }
  };

  const handleReplaceFile = async (file: File) => {
    if (!previewId) return;
    const fd = new FormData();
    fd.append('resumes', file);
    try {
      await postFormData<any>(`/talent/resumes/drafts/${previewId}/replace`, fd);
      toast('Resume replaced and re-extracted');
      await draftsQ.refetch();
      setPreviewId(null);
      setTimeout(() => setPreviewId(previewId), 0);
    } catch (e: any) {
      toast(e?.message || 'Could not replace resume.');
    }
  };

  return (
    <div className="stack">
      <Card title="Upload resumes (PDF / DOCX · max 5 MB each)">
        <div className="filters" style={{ marginBottom: 4 }}>
          <select
            value={selectedReqId}
            onChange={(e) => setSelectedReqId(e.target.value)}
            aria-label="Target open requisition (optional)"
          >
            <option value="">Assign requisition later (optional)</option>
            {openReqs.map((r: any) => (
              <option key={r._id} value={r._id}>
                {r.code} · {r.title} ({r.dept})
              </option>
            ))}
          </select>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => !uploading && fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !uploading) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (!uploading) void handleUploadFiles(e.dataTransfer.files);
          }}
          style={{
            border: `2px dashed ${dragOver ? 'var(--accent)' : 'var(--line-2)'}`,
            background: dragOver ? 'var(--accent-soft)' : 'var(--sunk)',
            borderRadius: 'var(--r)',
            padding: '28px 18px',
            textAlign: 'center',
            cursor: uploading ? 'wait' : 'pointer',
            transition: 'border-color .16s ease, background-color .16s ease',
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files) void handleUploadFiles(e.target.files);
            }}
          />
          <div style={{ fontWeight: 600, fontSize: '0.96rem', marginBottom: 4 }}>
            {uploading ? 'Uploading and extracting resume data…' : 'Drag & drop PDF or DOCX resumes here'}
          </div>
          <div className="sm muted">
            Or click to browse · Single or bulk upload (up to 10 files, 5 MB max each)
          </div>
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn sm primary" disabled={uploading}>
              {uploading ? 'Processing…' : 'Browse files'}
            </button>
          </div>
        </div>

        {uploadResults.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong className="sm">Recent upload results</strong>
              <button type="button" className="btn sm ghost" onClick={() => setUploadResults([])}>
                Clear
              </button>
            </div>
            {uploadResults.map((r, i) => (
              <div
                key={`${r._id || r.filename}-${i}`}
                className="row"
                style={{
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  border: '1px solid var(--line)',
                  borderRadius: 8,
                  background: 'var(--panel)',
                }}
              >
                <div>
                  <span className="sm" style={{ fontWeight: 600 }}>{r.filename}</span>{' '}
                  <span className="sm muted">({formatBytes(r.size)})</span>
                  {r.errorMessage && <div className="sm" style={{ color: 'var(--bad)' }}>{r.errorMessage}</div>}
                </div>
                <div className="inline">
                  {draftStatusPill(r.status)}
                  {r._id && r.status === 'ready' && (
                    <button type="button" className="btn sm" onClick={() => setPreviewId(r._id)}>
                      Review
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Resume extraction drafts">
        <div className="filters">
          <input
            type="search"
            placeholder="Search filename, candidate name, email, role…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search resume drafts"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter drafts by status"
          >
            <option value="">All statuses</option>
            <option value="ready">Verification pending</option>
            <option value="failed">Extraction failed</option>
            <option value="saved">Saved to pipeline</option>
          </select>
        </div>

        <Async q={draftsQ}>
          {() => (
            <Table
              rows={filteredDrafts}
              empty="No uploaded resume drafts yet. Upload PDF or DOCX resumes above to begin."
              cols={[
                {
                  h: 'File',
                  f: (d: any) => (
                    <div>
                      <b>{d.filename}</b>
                      <div className="sm muted">{formatBytes(d.size)} · {fdt(d.createdAt)}</div>
                    </div>
                  ),
                },
                {
                  h: 'Extracted candidate',
                  f: (d: any) => (
                    <div>
                      <b>{d.extracted?.name || <span className="muted">Not detected</span>}</b>
                      <div className="sm muted">{d.extracted?.email || '—'}</div>
                    </div>
                  ),
                },
                {
                  h: 'Role & experience',
                  f: (d: any) => (
                    <div>
                      <div>{d.extracted?.currentDesignation || '—'}</div>
                      <div className="sm muted">{d.extracted?.experienceLabel || 'Not specified'}</div>
                    </div>
                  ),
                },
                {
                  h: 'Status',
                  f: (d: any) => (
                    <div className="inline" style={{ gap: 6 }}>
                      {draftStatusPill(d.status)}
                      {d.duplicateCandidateIds?.length > 0 && (
                        <Pill kind="warn">Duplicate?</Pill>
                      )}
                    </div>
                  ),
                },
                {
                  h: 'Actions',
                  f: (d: any) => (
                    <div className="inline" style={{ gap: 6 }}>
                      <button type="button" className="btn sm primary" onClick={() => setPreviewId(d._id)}>
                        {d.status === 'saved' ? 'View' : 'Review & Save'}
                      </button>
                      {d.status === 'failed' && (
                        <button type="button" className="btn sm" onClick={() => void handleReextract(d._id)}>
                          Retry
                        </button>
                      )}
                      <button type="button" className="btn sm ghost" onClick={() => void downloadDraft(d._id)}>
                        Download
                      </button>
                      <button type="button" className="btn sm ghost" onClick={() => setDeleteTarget(d)}>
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

      {previewId && (
        <Modal
          title={previewData ? `Candidate Profile Preview · ${previewData.filename}` : 'Loading resume preview…'}
          wide
          onClose={closePreview}
        >
          {previewLoading || !previewData || !form ? (
            <Empty>Loading extracted candidate details…</Empty>
          ) : (
            <div className="grid" style={{ alignItems: 'start' }}>
              {/* Left column: Original Resume Preview */}
              <div className="stack" style={{ gap: 10 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{previewData.filename}</strong>
                    <div className="sm muted">{formatBytes(previewData.size)}</div>
                  </div>
                  <div className="inline">
                    <button type="button" className="btn sm" onClick={() => void downloadDraft(previewId)}>
                      Download
                    </button>
                    <button type="button" className="btn sm" onClick={() => replaceInputRef.current?.click()}>
                      Replace
                    </button>
                    <button type="button" className="btn sm ghost" onClick={() => void handleReextract(previewId)}>
                      Re-Extract
                    </button>
                    <input
                      ref={replaceInputRef}
                      type="file"
                      accept=".pdf,.docx"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleReplaceFile(f);
                        e.target.value = '';
                      }}
                    />
                  </div>
                </div>

                {previewData.errorMessage && (
                  <div className="alert bad">
                    <b>Extraction error</b>
                    <span>{previewData.errorMessage}</span>
                  </div>
                )}

                {previewFileUrl ? (
                  <iframe
                    title="Resume PDF preview"
                    src={previewFileUrl}
                    style={{ width: '100%', height: 460, border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }}
                  />
                ) : (
                  <div
                    style={{
                      border: '1px dashed var(--line-2)',
                      borderRadius: 8,
                      padding: 24,
                      textAlign: 'center',
                      background: 'var(--sunk)',
                    }}
                  >
                    <p className="sm muted">
                      {previewData.contentType === 'application/pdf'
                        ? 'Preview unavailable. Use Download to inspect the original PDF.'
                        : 'DOCX preview is not rendered inline. Use Download to open the original Word document.'}
                    </p>
                  </div>
                )}

                {previewData.extracted?.employmentHistory?.length > 0 && (
                  <div className="card" style={{ padding: 12 }}>
                    <h4 style={{ marginBottom: 6 }}>Detected employment history</h4>
                    <div className="list">
                      {previewData.extracted.employmentHistory.map((e: any, idx: number) => (
                        <div key={idx} style={{ alignItems: 'flex-start' }}>
                          <div>
                            <b>{e.designation || 'Role'}</b> {e.company ? `· ${e.company}` : ''}
                            <div className="sm muted">
                              {e.startDate} – {e.endDate} ({e.durationLabel})
                              {e.isInternship ? ' · Internship' : ''}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Right column: Editable Candidate Profile Form */}
              <div className="stack" style={{ gap: 10 }}>
                {(previewData.activeCooling || previewData.duplicates?.some((d: any) => d.coolingStatus === 'active' || (d.coolingPeriodUntil && new Date(d.coolingPeriodUntil) > new Date()))) && (
                  <div className="alert bad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <b>Cooling-off Active</b>
                    {previewData.activeCooling ? (
                      <div className="sm" style={{ display: 'grid', gap: 4 }}>
                        <div>
                          Previous application:{' '}
                          <b>
                            {previewData.activeCooling.requisitionCode
                              ? `${previewData.activeCooling.requisitionCode} · ${previewData.activeCooling.requisitionTitle}`
                              : previewData.activeCooling.requisitionTitle || '—'}
                          </b>{' '}
                          · Rejected on <b>{previewData.activeCooling.rejectedAt ? fdate(previewData.activeCooling.rejectedAt) : '—'}</b> · Eligible on{' '}
                          <b>{previewData.activeCooling.eligibleDate ? fdate(previewData.activeCooling.eligibleDate) : '—'}</b> ({previewData.activeCooling.remainingDays} day(s) remaining).
                        </div>
                        {previewData.activeCooling.candidateMessage && (
                          <div style={{ padding: '6px 8px', borderRadius: 4, background: 'rgba(255,255,255,0.4)' }}>
                            <b>Candidate notification:</b> {previewData.activeCooling.candidateMessage}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="sm">
                        {previewData.duplicates
                          .filter((d: any) => d.coolingPeriodUntil && new Date(d.coolingPeriodUntil) > new Date())
                          .map((d: any) => `${d.name} (${d.email}) is in cooling period until ${fdate(d.coolingPeriodUntil)} (${d.remainingCoolingDays ?? 0} day(s) remaining).`)
                          .join(' ')}
                      </span>
                    )}
                    <label className="chk" style={{ marginTop: 4 }}>
                      <input type="checkbox" checked={overrideCooling} onChange={(e) => setOverrideCooling(e.target.checked)} />
                      HR override active cooling-off restriction
                    </label>
                  </div>
                )}
                {previewData.duplicates?.length > 0 && (
                  <div className="stack" style={{ gap: 8 }}>
                    <div className="alert warn">
                      <b>Potential duplicate candidate detected</b>
                      <span className="sm">
                        Matches existing record(s). Choose whether to update an existing candidate or create a new job application.
                      </span>
                      <select
                        value={updateDupId}
                        onChange={(e) => setUpdateDupId(e.target.value)}
                        style={{ marginTop: 6, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--line-2)', background: 'var(--panel)' }}
                      >
                        <option value="">Create new candidate / application for selected requisition</option>
                        {previewData.duplicates.map((dup: any) => (
                          <option key={dup._id} value={dup._id}>
                            Update existing: {dup.name} ({dup.email}) — {dup.stage}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div className="fld" style={{ flex: 1, minWidth: 220 }}>
                    <label>Target Open Requisition <span className="req">*</span></label>
                    <select value={saveReqId} onChange={(e) => setSaveReqId(e.target.value)}>
                      <option value="">Select open requisition…</option>
                      {openReqs.map((r: any) => (
                        <option key={r._id} value={r._id}>
                          {r.code} · {r.title} ({r.dept})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    className={`btn sm ${manualEdit ? 'primary' : 'ghost'}`}
                    style={{ marginTop: 18 }}
                    onClick={() => {
                      setManualEdit((v) => !v);
                      setTimeout(() => nameInputRef.current?.focus(), 0);
                    }}
                  >
                    {manualEdit ? 'Editing Manually ✓' : '✎ Manual Edit'}
                  </button>
                </div>

                {manualEdit && (
                  <div className="alert info" style={{ padding: '8px 10px' }}>
                    <span>Manual edit mode active — update any extracted fields below and click <b>Save Draft</b> or <b>Save Candidate</b>.</span>
                  </div>
                )}

                <div className="grid-form">
                  <div className="fld">
                    <label>Full Name <span className="req">*</span> {fieldPill(form.name?.trim() ? previewData.fieldStatus?.name : 'unavailable')}</label>
                    <input ref={nameInputRef} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Email <span className="req">*</span> {fieldPill(form.email?.trim() ? previewData.fieldStatus?.email : 'unavailable')}</label>
                    <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Mobile {fieldPill(form.phone?.trim() ? previewData.fieldStatus?.phone : 'unavailable')}</label>
                    <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Location {fieldPill(form.location?.trim() ? previewData.fieldStatus?.location : 'unavailable')}</label>
                    <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Current Designation {fieldPill(form.currentDesignation?.trim() ? previewData.fieldStatus?.currentDesignation : 'needs_verification')}</label>
                    <input value={form.currentDesignation} onChange={(e) => setForm({ ...form, currentDesignation: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Current Company {fieldPill(form.currentCompany?.trim() ? previewData.fieldStatus?.currentCompany : 'unavailable')}</label>
                    <input value={form.currentCompany} onChange={(e) => setForm({ ...form, currentCompany: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Department {fieldPill(form.department?.trim() ? previewData.fieldStatus?.department : 'needs_verification')}</label>
                    <input value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
                  </div>
                  <div className="fld">
                    <label>Total Experience {fieldPill(form.experienceLabel?.trim() ? previewData.fieldStatus?.experienceLabel : 'needs_verification')}</label>
                    <input value={form.experienceLabel} onChange={(e) => setForm({ ...form, experienceLabel: e.target.value })} />
                  </div>
                  <div className="fld full">
                    <label>Skills (comma-separated) {fieldPill(previewData.fieldStatus?.skills)}</label>
                    <input value={form.skillsText} onChange={(e) => setForm({ ...form, skillsText: e.target.value })} />
                  </div>
                  <div className="fld full">
                    <label>Education (one per line) {fieldPill(previewData.fieldStatus?.education)}</label>
                    <textarea rows={2} value={form.educationText} onChange={(e) => setForm({ ...form, educationText: e.target.value })} />
                  </div>
                  <div className="fld full">
                    <label>HR Screening Remarks</label>
                    <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                  </div>
                </div>

                <div className="dlg-actions">
                  <button type="button" className="btn ghost" onClick={() => setPreviewId(null)}>
                    Close
                  </button>
                  <button type="button" className="btn" onClick={() => void handleSaveDraft()}>
                    Save Draft
                  </button>
                  <button type="button" className="btn primary" onClick={() => void handleSaveCandidate()}>
                    {updateDupId ? 'Update Existing Candidate' : 'Save Candidate'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </Modal>
      )}

      {deleteTarget && (
        <Confirm
          title="Delete resume draft?"
          message={`This removes the uploaded draft "${deleteTarget.filename}". Saved candidates in the pipeline are not affected.`}
          ok="Delete draft"
          danger
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await act(() => del(`/talent/resumes/drafts/${deleteTarget._id}`), 'Resume draft deleted');
            setDeleteTarget(null);
            await draftsQ.refetch();
          }}
        />
      )}
    </div>
  );
}
